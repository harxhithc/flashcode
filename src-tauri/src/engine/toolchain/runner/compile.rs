use crate::engine::perf_trace;
use crate::engine::platform::{build_prepended_path, resolve_home_dir};
use crate::engine::process::{ProcessCancel, ProcessSpec};
use crate::engine::toolchain::{
    bootstrap, find_elf_in_build_dir, sketch_layout, BuildResult, LastBuildArtifact,
    ToolchainEngine, ToolchainRuntimeState,
};
use serde_json::json;
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) type DeferredStateSave = Box<dyn FnOnce() + Send + 'static>;

static FALLBACK_TOOLCHAIN_STATE: OnceLock<Arc<ToolchainRuntimeState>> = OnceLock::new();

impl ToolchainEngine {
    /// Remove stale `sketch.yaml` profiles left behind by earlier FlashCode versions or board switches
    /// when the pinned profile does not include the active target platform (`vendor:arch`),
    /// preventing `arduino-cli` from hiding globally installed cores.
    pub(crate) fn sanitize_stale_sketch_profile(sketch_path: &Path, fqbn: &str) -> bool {
        let dir = if sketch_path.is_dir() {
            sketch_path
        } else if let Some(parent) = sketch_path.parent() {
            parent
        } else {
            return false;
        };
        let yaml_path = dir.join("sketch.yaml");
        if !yaml_path.is_file() {
            return false;
        }
        let Ok(content) = std::fs::read_to_string(&yaml_path) else {
            return false;
        };
        let has_profile = content.contains("default_profile:") || content.contains("profiles:");
        if !has_profile {
            return false;
        }
        let target_platform = fqbn.split(':').take(2).collect::<Vec<_>>().join(":");
        if target_platform.is_empty() {
            return false;
        }
        if !content.contains(&target_platform) {
            return std::fs::remove_file(&yaml_path).is_ok();
        }
        false
    }

    pub(super) fn build_compile_args(
        fqbn: &str,
        compile_dir: &Path,
        build_dir: &Path,
        jobs: usize,
        ccache_bin_dir: Option<&Path>,
    ) -> Vec<String> {
        let mut args = vec![
            "compile".to_string(),
            "--fqbn".to_string(),
            fqbn.to_string(),
            compile_dir.to_string_lossy().to_string(),
            "--build-path".to_string(),
            build_dir.to_string_lossy().to_string(),
            "--no-color".to_string(),
            "--jobs".to_string(),
            jobs.to_string(),
        ];

        if let Some(bin_dir) = ccache_bin_dir {
            args.push("--build-property".to_string());
            args.push(format!(
                "compiler.path={}{}",
                bin_dir.to_string_lossy(),
                std::path::MAIN_SEPARATOR
            ));

            let elf_cmd = if fqbn.starts_with("arduino:avr") {
                "compiler.c.elf.cmd=avr-gcc-real"
            } else if fqbn.starts_with("esp32:") || fqbn.starts_with("esp8266:") {
                "compiler.c.elf.cmd={compiler.prefix}g++-real"
            } else {
                "compiler.c.elf.cmd={compiler.c.elf.cmd}-real"
            };
            args.push("--build-property".to_string());
            args.push(elf_cmd.to_string());
        }

        args
    }

    /// Compile a sketch using arduino-cli with clean flags and safe ccache wrapper
    pub async fn compile(
        &self,
        sketch_path: &Path,
        fqbn: &str,
        app: Option<&AppHandle>,
        window_label: Option<&str>,
        stage: &str,
    ) -> Result<BuildResult, String> {
        self.compile_with_cancel(
            sketch_path,
            fqbn,
            app,
            window_label,
            stage,
            ProcessCancel::none(),
            None,
        )
        .await
    }

    /// Compile a sketch using arduino-cli with an explicit `ProcessCancel` token.
    ///
    /// `state_key_path` identifies the logical workspace when `sketch_path` is a
    /// temporary staging copy (unsaved editor buffer). Persisted compile state is
    /// keyed by it so agent runs see the user's latest build result.
    #[allow(clippy::too_many_arguments)]
    pub async fn compile_with_cancel(
        &self,
        sketch_path: &Path,
        fqbn: &str,
        app: Option<&AppHandle>,
        window_label: Option<&str>,
        stage: &str,
        cancel: ProcessCancel,
        state_key_path: Option<&Path>,
    ) -> Result<BuildResult, String> {
        let (res, _layout, pending_save) = self
            .compile_with_cancel_and_layout(
                sketch_path,
                fqbn,
                app,
                window_label,
                stage,
                cancel,
                state_key_path,
                None,
                bootstrap::CoreProvisionMode::InstallAndWait,
            )
            .await?;
        if let Some(save) = pending_save {
            tokio::task::spawn_blocking(save);
        }
        Ok(res)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn compile_with_cancel_and_layout(
        &self,
        sketch_path: &Path,
        fqbn: &str,
        app: Option<&AppHandle>,
        window_label: Option<&str>,
        stage: &str,
        cancel: ProcessCancel,
        state_key_path: Option<&Path>,
        explicit_state: Option<Arc<ToolchainRuntimeState>>,
        core_mode: bootstrap::CoreProvisionMode,
    ) -> Result<
        (
            BuildResult,
            sketch_layout::SketchLayout,
            Option<DeferredStateSave>,
        ),
        String,
    > {
        let start = Instant::now();
        if cancel.is_cancelled() {
            return Err("Operation cancelled by user.".to_string());
        }
        let sanitize_span = perf_trace::SpanGuard::start("compile.sanitize_profile", "compile");
        let removed_profile = Self::sanitize_stale_sketch_profile(sketch_path, fqbn);
        sanitize_span.finish(json!({ "removed": removed_profile }));
        if removed_profile {
            if let Some(a) = app {
                let _ = a.emit(
                    "compiler-log",
                    "[Compiler] Removed stale sketch.yaml profile that did not match the selected board.",
                );
            }
        }
        let layout_span = perf_trace::SpanGuard::start("compile.sketch_layout", "compile");
        let layout = sketch_layout::prepare(sketch_path)?;
        layout_span.finish(json!({ "warnings": layout.warnings.len() }));
        if let Some(a) = app {
            for warning in &layout.warnings {
                let _ = a.emit("compiler-log", warning.as_str());
            }
        }
        let cfg_span = perf_trace::SpanGuard::start("compile.ensure_config", "compile");
        let _ = bootstrap::ensure_managed_arduino_config();
        cfg_span.finish(serde_json::Value::Null);
        let toolchain_state = explicit_state
            .or_else(|| {
                app.and_then(|a| a.try_state::<crate::state::AppState>())
                    .map(|s| Arc::clone(&s.toolchain))
            })
            .unwrap_or_else(|| {
                Arc::clone(
                    FALLBACK_TOOLCHAIN_STATE.get_or_init(|| Arc::new(ToolchainRuntimeState::new())),
                )
            });
        if toolchain_state.is_starter_libs_active() {
            let wait_span = perf_trace::SpanGuard::start("compile.wait_starter_libs", "compile");
            let waited = toolchain_state
                .wait_for_starter_libs_if_active(&cancel, Duration::from_secs(60))
                .await?;
            wait_span.finish(json!({ "waited": waited }));
        }
        let core_span = perf_trace::SpanGuard::start("compile.ensure_core", "compile");
        let core_res = match core_mode {
            bootstrap::CoreProvisionMode::InstallAndWait => {
                bootstrap::ensure_core_for_fqbn(Arc::clone(&toolchain_state), fqbn, app, &cancel)
                    .await
            }
            bootstrap::CoreProvisionMode::EnqueueBackgroundAndStop => {
                match bootstrap::check_core_for_upload(
                    Arc::clone(&toolchain_state),
                    fqbn,
                    app,
                    &cancel,
                )
                .await
                {
                    bootstrap::CoreUploadCheck::Ready => Ok(()),
                    bootstrap::CoreUploadCheck::Stopped { message, .. } => Err(message),
                    bootstrap::CoreUploadCheck::Cancelled => {
                        Err("Operation cancelled by user.".to_string())
                    }
                }
            }
        };
        core_span.finish(json!({ "ok": core_res.is_ok() }));
        core_res?;
        if cancel.is_cancelled() {
            return Err("Operation cancelled by user.".to_string());
        }
        if let Some(a) = app {
            let _ = a.emit(
                "compiler-log",
                format!("[Compiler] Compiling for {}...", fqbn),
            );
        }
        let state_key = state_key_path.unwrap_or(sketch_path);
        let build_dir = Self::get_build_dir(state_key, fqbn);
        Self::touch_build_dir(&build_dir);
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);

        // Safe ccache wrapper (symlinks on Unix, hardlink/copy shims on Windows)
        let ccache_span = perf_trace::SpanGuard::start("compile.ccache_sync", "compile");
        let extra_dirs = self.ensure_ccache_symlinks();
        let ccache_used = extra_dirs.is_some();
        ccache_span.finish(json!({ "used": ccache_used }));
        let args = Self::build_compile_args(
            fqbn,
            &layout.compile_dir,
            &build_dir,
            cpus,
            extra_dirs.as_ref().map(|_| self.ccache_bin_dir.as_path()),
        );

        let mut spec = ProcessSpec::arduino_cli(&self.arduino_cli_path)
            .timeout(Duration::from_secs(600))
            .args(&args);

        if let Some(extra_dirs) = extra_dirs {
            let home = resolve_home_dir();
            let mut prepend_dirs = vec![
                self.ccache_bin_dir.clone(),
                PathBuf::from(&home).join(".local").join("bin"),
            ];
            prepend_dirs.extend(extra_dirs);
            if let Some(new_path) = build_prepended_path(&prepend_dirs) {
                spec = spec.env("PATH", new_path);
            }
            spec = spec
                .env("CCACHE_DIR", &self.ccache_dir)
                .env("CCACHE_MAXSIZE", "5G")
                .env(
                    "CCACHE_SLOPPINESS",
                    "file_stat_matches,include_file_mtime,pch_defines,time_macros",
                );
        }

        let ccache_before = if ccache_used && perf_trace::is_enabled() {
            self.read_ccache_stats().await
        } else {
            None
        };
        let cli_span = perf_trace::SpanGuard::start("compile.cli_exec", "compile");
        let (success, collected_stdout, collected_stderr) =
            Self::run_streaming_command_with_redaction(
                spec,
                cancel,
                app,
                window_label,
                stage,
                "Failed to spawn arduino-cli",
                &[],
                &layout.remaps,
            )
            .await?;
        cli_span.finish(json!({
            "success": success,
            "stdout_bytes": collected_stdout.len(),
            "stderr_bytes": collected_stderr.len(),
        }));
        let ccache_delta = if let Some(before) = ccache_before {
            self.read_ccache_stats()
                .await
                .map(|after| super::ccache::CcacheStats::delta(before, after))
        } else {
            None
        };
        if let Some(delta) = ccache_delta {
            perf_trace::event(
                "compile.ccache_stats",
                "compile",
                json!({
                    "hits_direct": delta.hits_direct,
                    "hits_preprocessed": delta.hits_preprocessed,
                    "misses": delta.misses,
                    "uncacheable": delta.uncacheable,
                }),
            );
        }
        let remap_span = perf_trace::SpanGuard::start("compile.remap_output", "compile");
        let (collected_stdout, collected_stderr) = if layout.remaps.is_empty() {
            (collected_stdout, collected_stderr)
        } else {
            (
                layout.remap_output(&collected_stdout),
                layout.remap_output(&collected_stderr),
            )
        };
        remap_span.finish(json!({ "remapped": !layout.remaps.is_empty() }));

        let elapsed = start.elapsed().as_millis();
        let cached_build = collected_stdout.contains("Using previously compiled file")
            || collected_stdout.contains("Using precompiled core")
            || ccache_delta.is_some_and(|d| d.total_hits() > 0);

        let win_key = window_label.unwrap_or("main").to_string();
        let app_state = app.and_then(|a| a.try_state::<crate::state::AppState>());
        let prune_dir = build_dir.clone();
        let pending_save: Option<DeferredStateSave> = if let Some(ref st) = app_state {
            let diag_span = perf_trace::SpanGuard::start("compile.diag_parse", "compile");
            let combined_logs: Cow<'_, str> = if collected_stderr.is_empty() {
                Cow::Borrowed(&collected_stdout)
            } else if collected_stdout.is_empty() {
                Cow::Borrowed(&collected_stderr)
            } else {
                Cow::Owned(format!("{}\n{}", collected_stdout, collected_stderr))
            };
            let diag_report = crate::engine::diagnostics::parse_compiler_diagnostics(
                &combined_logs,
                Some(state_key),
                success,
            );
            diag_span.finish(json!({ "diagnostics": diag_report.diagnostics.len() }));
            let save_span = perf_trace::SpanGuard::start("compile.state_save", "compile");
            let snapshot = crate::engine::compile_state::CompileStateSnapshot::new(
                state_key,
                fqbn,
                success,
                stage,
                elapsed,
                diag_report.clone(),
                &collected_stdout,
                &collected_stderr,
            );
            let save_fn = st.toolchain.record_compile_state(state_key, snapshot);
            st.toolchain
                .record_last_diagnostic_report(&win_key, diag_report);
            save_span.finish(json!({ "deferred": true }));
            Some(Box::new(move || {
                let bg_span = perf_trace::SpanGuard::start("compile.state_save_bg", "compile");
                save_fn();
                bg_span.finish(serde_json::Value::Null);
                ToolchainEngine::prune_old_build_dirs(&prune_dir);
            }))
        } else {
            Some(Box::new(move || {
                ToolchainEngine::prune_old_build_dirs(&prune_dir);
            }))
        };

        if success {
            if let Some(elf_path) = find_elf_in_build_dir(&build_dir) {
                let elf_str = elf_path.to_string_lossy().to_string();
                if let Some(ref st) = app_state {
                    st.toolchain.record_last_build_artifact(
                        &win_key,
                        LastBuildArtifact {
                            elf_path: elf_str.clone(),
                            fqbn: fqbn.to_string(),
                        },
                    );
                }

                let app_opt = app.cloned();
                let fqbn_owned = fqbn.to_string();
                tokio::spawn(async move {
                    if let Ok(report) =
                        crate::engine::memory_analyzer::analyze_firmware_memory(elf_str, fqbn_owned)
                            .await
                    {
                        if let Some(app_handle) = app_opt {
                            if let Some(st) = app_handle.try_state::<crate::state::AppState>() {
                                st.toolchain
                                    .record_last_memory_report(&win_key, report.clone());
                            }
                            let _ = app_handle.emit("compile-memory-report", &report);
                            let _ = app_handle
                                .emit(&format!("compile-memory-report-{}", win_key), &report);
                        }
                    }
                });
            }
        }

        Ok((
            BuildResult {
                success,
                elapsed_ms: elapsed,
                stdout: collected_stdout,
                stderr: collected_stderr,
                ccache_used,
                cached_build,
            },
            layout,
            pending_save,
        ))
    }
}
