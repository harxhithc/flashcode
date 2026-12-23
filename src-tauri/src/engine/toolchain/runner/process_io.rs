use crate::engine::dependencies::{DependencyEngine, InstalledDirsFingerprint};
use crate::engine::paths::collect_sketch_sources;
use crate::engine::perf_trace;
use crate::engine::platform::atomic_write_json;
use crate::engine::process::{
    run_streaming_with_flush, ProcessCancel, ProcessSpec, StreamEvent, StreamSource,
};
use crate::engine::toolchain::state::{
    compute_core_inventory_fingerprint, CoreInventoryFingerprint, PathFingerprint,
    ToolchainRuntimeState,
};
use crate::engine::toolchain::{
    canonical_sketch_root, emit_upload_progress_batch, sketch_layout, ToolchainEngine,
    UploadProgressEntry,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::path::Path;
use std::time::Duration;
use tauri::AppHandle;

const COMPILE_COMMANDS_META_FILE: &str = "compile_commands.meta.json";
const COMPILE_COMMANDS_META_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct CompileCommandsMeta {
    version: u32,
    fqbn: String,
    core_fp: CoreInventoryFingerprint,
    installed_libs_fp: InstalledDirsFingerprint,
    sketch_files_digest: String,
}

fn sketch_files_digest(sketch_root: &Path) -> String {
    let mut entries = collect_sketch_sources(sketch_root, 4);
    let yaml_path = sketch_root.join("sketch.yaml");
    if yaml_path.is_file() {
        entries.push((yaml_path, "sketch.yaml".to_string()));
    }
    entries.sort_by(|a, b| a.1.cmp(&b.1));
    let mut hasher = Sha256::new();
    for (abs_path, rel) in entries {
        let fp = PathFingerprint::of(&abs_path);
        hasher.update(rel.as_bytes());
        hasher.update([0u8, u8::from(fp.exists)]);
        hasher.update(fp.mtime_nanos.to_le_bytes());
        hasher.update(fp.len.to_le_bytes());
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{:02x}", byte);
    }
    hex
}

fn compute_compile_commands_meta(
    cli_path: &Path,
    sketch_path: &Path,
    fqbn: &str,
) -> CompileCommandsMeta {
    let sketch_root = canonical_sketch_root(sketch_path);
    CompileCommandsMeta {
        version: COMPILE_COMMANDS_META_VERSION,
        fqbn: fqbn.to_string(),
        core_fp: compute_core_inventory_fingerprint(cli_path),
        installed_libs_fp: DependencyEngine::installed_dirs_fingerprint(),
        sketch_files_digest: sketch_files_digest(&sketch_root),
    }
}

fn compile_commands_cache_hit(build_dir: &Path, expected: &CompileCommandsMeta) -> bool {
    let build_db = build_dir.join("compile_commands.json");
    if std::fs::metadata(&build_db)
        .map(|m| !m.is_file() || m.len() == 0)
        .unwrap_or(true)
    {
        return false;
    }
    let meta_path = build_dir.join(COMPILE_COMMANDS_META_FILE);
    std::fs::read(&meta_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<CompileCommandsMeta>(&bytes).ok())
        .is_some_and(|stored| &stored == expected)
}

pub(super) const LINE_BATCH_MAX_LINES: usize = 64;
pub(super) const LINE_BATCH_MAX_BYTES: usize = 16 * 1024;
pub(super) const LINE_BATCH_FLUSH_INTERVAL: Duration = Duration::from_millis(32);

pub(super) struct LineBatcher {
    entries: Vec<UploadProgressEntry>,
    bytes: usize,
    max_lines: usize,
    max_bytes: usize,
}

impl LineBatcher {
    pub(super) fn new(max_lines: usize, max_bytes: usize) -> Self {
        Self {
            entries: Vec::new(),
            bytes: 0,
            max_lines,
            max_bytes,
        }
    }

    pub(super) fn push_sanitized<F>(
        &mut self,
        source: StreamSource,
        raw_line: &str,
        secrets: &[&str],
        path_remaps: &[(String, String)],
        mut emit: F,
    ) where
        F: FnMut(&[UploadProgressEntry]),
    {
        let mut safe_line = ToolchainEngine::redact_secrets(raw_line, secrets);
        for (from, to) in path_remaps {
            if safe_line.contains(from.as_str()) {
                safe_line = Cow::Owned(safe_line.replace(from.as_str(), to.as_str()));
            }
        }
        let trimmed = safe_line.trim();
        if trimmed.is_empty() {
            return;
        }
        let msg_type = match source {
            StreamSource::Stdout => "stdout",
            StreamSource::Stderr => "stderr",
        };
        let added = trimmed.len();
        if !self.entries.is_empty() && self.bytes + added > self.max_bytes {
            self.flush(&mut emit);
        }
        self.bytes += added;
        self.entries.push(UploadProgressEntry {
            msg_type,
            message: trimmed.to_string(),
        });
        if self.entries.len() >= self.max_lines || self.bytes >= self.max_bytes {
            self.flush(&mut emit);
        }
    }

    pub(super) fn flush<F>(&mut self, mut emit: F)
    where
        F: FnMut(&[UploadProgressEntry]),
    {
        if self.entries.is_empty() {
            return;
        }
        emit(&self.entries);
        self.entries.clear();
        self.bytes = 0;
    }
}

impl ToolchainEngine {
    fn needs_redaction(input: &str, secrets: &[&str]) -> bool {
        secrets
            .iter()
            .any(|secret| !secret.is_empty() && input.contains(secret))
    }

    pub(super) fn redact_secrets<'a>(input: &'a str, secrets: &[&str]) -> Cow<'a, str> {
        if !Self::needs_redaction(input, secrets) {
            return Cow::Borrowed(input);
        }
        let mut out = input.to_string();
        for secret in secrets {
            if !secret.is_empty() && out.contains(secret) {
                out = out.replace(secret, "***");
            }
        }
        Cow::Owned(out)
    }

    /// Execute a `ProcessSpec` while streaming batched stdout/stderr lines via `upload-progress-batch`
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn run_streaming_command_with_redaction(
        spec: ProcessSpec,
        cancel: ProcessCancel,
        app: Option<&AppHandle>,
        window_label: Option<&str>,
        stage: &str,
        spawn_err_prefix: &str,
        secrets: &[&str],
        path_remaps: &[(String, String)],
    ) -> Result<(bool, String, String), String> {
        let stream_t0 = perf_trace::now();
        let mut line_count: u64 = 0;
        let mut emit_count: u64 = 0;
        let mut emit_bytes: u64 = 0;
        let mut batcher = LineBatcher::new(LINE_BATCH_MAX_LINES, LINE_BATCH_MAX_BYTES);
        let mut emit_batch = |entries: &[UploadProgressEntry]| {
            emit_count += 1;
            for entry in entries {
                emit_bytes += entry.message.len() as u64;
            }
            emit_upload_progress_batch(app, window_label, stage, entries);
        };
        let out =
            run_streaming_with_flush(
                spec,
                cancel,
                Some(LINE_BATCH_FLUSH_INTERVAL),
                |ev| match ev {
                    StreamEvent::Line(source, line) => {
                        line_count += 1;
                        batcher.push_sanitized(source, line, secrets, path_remaps, &mut emit_batch);
                    }
                    StreamEvent::Flush => batcher.flush(&mut emit_batch),
                },
            )
            .await
            .map_err(|e| {
                perf_trace::finish(
                    stream_t0,
                    "stream.summary",
                    "stream",
                    json!({
                        "stage": stage,
                        "line_count": line_count,
                        "emit_count": emit_count,
                        "emit_bytes": emit_bytes,
                        "success": false,
                    }),
                );
                format!("{}: {}", spawn_err_prefix, e)
            })?;

        perf_trace::finish(
            stream_t0,
            "stream.summary",
            "stream",
            json!({
                "stage": stage,
                "line_count": line_count,
                "emit_count": emit_count,
                "emit_bytes": emit_bytes,
                "success": out.success,
            }),
        );

        let stdout = if Self::needs_redaction(&out.stdout, secrets) {
            Self::redact_secrets(&out.stdout, secrets).into_owned()
        } else {
            out.stdout
        };
        let stderr = if Self::needs_redaction(&out.stderr, secrets) {
            Self::redact_secrets(&out.stderr, secrets).into_owned()
        } else {
            out.stderr
        };
        Ok((out.success, stdout, stderr))
    }

    /// Generates `compile_commands.json` using `arduino-cli compile --only-compilation-database`
    /// inside the isolated `build_dir` cache (reusing cached output when the fingerprint matches)
    /// and returns the directory path containing it for `clangd --compile-commands-dir`.
    pub async fn generate_compile_commands(
        &self,
        sketch_path: &Path,
        fqbn: &str,
    ) -> Result<String, String> {
        self.generate_compile_commands_with_cancel(sketch_path, fqbn, ProcessCancel::none())
            .await
    }

    /// Background IPC path: hits the fingerprint cache lock-free, yields immediately when
    /// a user Verify/Upload holds `build_lock`, and cancels if Verify/Upload starts mid-run.
    pub(crate) async fn generate_compile_commands_for_state(
        &self,
        state: &ToolchainRuntimeState,
        sketch_path: &Path,
        fqbn: &str,
    ) -> Result<String, String> {
        let cli_path = self.arduino_cli_path.clone();
        let sketch_owned = sketch_path.to_path_buf();
        let fqbn_owned = fqbn.to_string();
        let (build_dir, expected_meta, hit) = tokio::task::spawn_blocking(move || {
            let dir = Self::get_build_dir(&sketch_owned, &fqbn_owned);
            let meta = compute_compile_commands_meta(&cli_path, &sketch_owned, &fqbn_owned);
            let hit = compile_commands_cache_hit(&dir, &meta);
            (dir, meta, hit)
        })
        .await
        .map_err(|e| format!("Failed to check compile_commands cache: {}", e))?;
        if hit {
            return Ok(build_dir.to_string_lossy().to_string());
        }
        if state.has_active_build() {
            return Err("Skipped compile_commands generation while build is active.".to_string());
        }
        let Ok(_build_guard) = state.build_lock.try_lock() else {
            return Err(
                "Skipped compile_commands generation while build lock is busy.".to_string(),
            );
        };
        let cancel = state.begin_bg_compile_db_cancel();
        let res = self
            .run_generate_compile_commands(
                sketch_path,
                fqbn,
                &build_dir,
                &expected_meta,
                cancel.clone(),
            )
            .await;
        state.clear_bg_compile_db_cancel(&cancel);
        res
    }

    pub(crate) async fn generate_compile_commands_with_cancel(
        &self,
        sketch_path: &Path,
        fqbn: &str,
        cancel: ProcessCancel,
    ) -> Result<String, String> {
        let cli_path = self.arduino_cli_path.clone();
        let sketch_owned = sketch_path.to_path_buf();
        let fqbn_owned = fqbn.to_string();
        let (build_dir, expected_meta, hit) = tokio::task::spawn_blocking(move || {
            let dir = Self::get_build_dir(&sketch_owned, &fqbn_owned);
            let meta = compute_compile_commands_meta(&cli_path, &sketch_owned, &fqbn_owned);
            let hit = compile_commands_cache_hit(&dir, &meta);
            (dir, meta, hit)
        })
        .await
        .map_err(|e| format!("Failed to check compile_commands cache: {}", e))?;
        if hit {
            return Ok(build_dir.to_string_lossy().to_string());
        }
        self.run_generate_compile_commands(sketch_path, fqbn, &build_dir, &expected_meta, cancel)
            .await
    }

    async fn run_generate_compile_commands(
        &self,
        sketch_path: &Path,
        fqbn: &str,
        build_dir: &Path,
        expected_meta: &CompileCommandsMeta,
        cancel: ProcessCancel,
    ) -> Result<String, String> {
        let layout = sketch_layout::prepare(sketch_path)?;

        let output = run_streaming_with_flush(
            ProcessSpec::arduino_cli(&self.arduino_cli_path)
                .timeout(Duration::from_secs(120))
                .args(["compile", "--only-compilation-database", "--fqbn", fqbn])
                .arg("--build-path")
                .arg(build_dir)
                .arg(&layout.compile_dir)
                .arg("--no-color"),
            cancel,
            None,
            |_| {},
        )
        .await
        .map_err(|e| format!("Failed to run arduino-cli for compile_commands.json: {}", e))?;

        let build_db = build_dir.join("compile_commands.json");
        if !build_db.exists() {
            let stderr = layout.remap_output(output.stderr.trim());
            return Err(if stderr.is_empty() {
                "arduino-cli did not produce compile_commands.json".to_string()
            } else {
                stderr
            });
        }

        // clangd resolves entries against the user's real files, not the
        // internal sketch view, so rewrite the database before returning it.
        if !layout.remaps.is_empty() {
            if let Ok(contents) = std::fs::read_to_string(&build_db) {
                let rewritten = layout.remap_output(&contents);
                if rewritten != contents {
                    let _ = std::fs::write(&build_db, rewritten);
                }
            }
        }
        let _ = atomic_write_json(&build_dir.join(COMPILE_COMMANDS_META_FILE), expected_meta);

        Ok(build_dir.to_string_lossy().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    #[test]
    fn compile_commands_cache_hits_and_invalidates_on_sketch_or_fqbn_change() {
        let root = std::env::temp_dir().join(format!("fc_cc_meta_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sketch = root.join("Blink");
        let build_dir = root.join("build");
        std::fs::create_dir_all(&sketch).unwrap();
        std::fs::create_dir_all(&build_dir).unwrap();
        let ino = sketch.join("Blink.ino");
        std::fs::write(&ino, "void setup(){} void loop(){}").unwrap();
        let cli = root.join("arduino-cli");
        std::fs::write(&cli, b"stub").unwrap();

        let meta_uno = compute_compile_commands_meta(&cli, &sketch, "arduino:avr:uno");
        assert!(!compile_commands_cache_hit(&build_dir, &meta_uno));

        std::fs::write(build_dir.join("compile_commands.json"), b"[]").unwrap();
        atomic_write_json(&build_dir.join(COMPILE_COMMANDS_META_FILE), &meta_uno).unwrap();
        assert!(compile_commands_cache_hit(&build_dir, &meta_uno));

        let meta_esp = compute_compile_commands_meta(&cli, &sketch, "esp32:esp32:esp32");
        assert!(!compile_commands_cache_hit(&build_dir, &meta_esp));

        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(sketch.join("extra.h"), "int v = 1;").unwrap();
        let meta_after_header = compute_compile_commands_meta(&cli, &sketch, "arduino:avr:uno");
        assert!(!compile_commands_cache_hit(&build_dir, &meta_after_header));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn begin_build_cancel_aborts_background_compile_commands_without_deadlock() {
        let root = std::env::temp_dir().join(format!("fc_cc_cancel_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sketch = root.join("CancelSketch");
        let build_dir = root.join("build");
        std::fs::create_dir_all(&sketch).unwrap();
        std::fs::create_dir_all(&build_dir).unwrap();
        std::fs::write(
            sketch.join("CancelSketch.ino"),
            "void setup(){} void loop(){}",
        )
        .unwrap();

        #[cfg(unix)]
        let fake_cli = {
            use std::os::unix::fs::PermissionsExt;
            let p = root.join("fake-cli.sh");
            std::fs::write(&p, "#!/bin/sh\nsleep 5\n").unwrap();
            let mut perms = std::fs::metadata(&p).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&p, perms).unwrap();
            p
        };
        #[cfg(windows)]
        let fake_cli = {
            let p = root.join("fake-cli.bat");
            std::fs::write(&p, "@echo off\r\nping -n 6 127.0.0.1 >nul\r\n").unwrap();
            p
        };

        let engine = ToolchainEngine {
            arduino_cli_path: fake_cli.clone(),
            ccache_path: None,
            ccache_dir: root.join("ccache"),
            ccache_bin_dir: root.join("ccache-bin"),
        };
        let state = Arc::new(ToolchainRuntimeState::new());
        let cancel = state.begin_bg_compile_db_cancel();
        let meta = compute_compile_commands_meta(&fake_cli, &sketch, "arduino:avr:uno");
        let state_bg = Arc::clone(&state);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let _build_cancel = state_bg.begin_build_cancel(Some("main"));
        });

        let t0 = Instant::now();
        let res = engine
            .run_generate_compile_commands(&sketch, "arduino:avr:uno", &build_dir, &meta, cancel)
            .await;
        assert!(res.is_err());
        assert!(
            t0.elapsed() < Duration::from_millis(250),
            "expected preemption <250ms, got {:?}",
            t0.elapsed()
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
