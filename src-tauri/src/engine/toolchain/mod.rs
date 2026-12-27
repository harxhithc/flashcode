pub mod boards;
pub mod bootstrap;
mod build_cancel;
pub mod cores;
pub mod install_queue;
pub mod runner;
pub mod sketch_layout;
pub mod state;

pub use boards::*;
pub use cores::*;
pub use state::ToolchainRuntimeState;

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

pub const ESP32_INDEX_URL: &str = bootstrap::DEFAULT_BOARD_URLS[0];
pub const ESP8266_INDEX_URL: &str = bootstrap::DEFAULT_BOARD_URLS[1];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuildResult {
    pub success: bool,
    pub elapsed_ms: u128,
    pub stdout: String,
    pub stderr: String,
    pub ccache_used: bool,
    pub cached_build: bool,
}

use crate::engine::platform::{emit_window_or_app, resolve_arduino_cli, resolve_home_dir};

pub const BUILD_DIR_MAX_COUNT: usize = 16;
pub const BUILD_DIR_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const BUILD_LAST_USED_FILE: &str = ".last-used";

pub fn canonical_sketch_root(path_or_dir: &Path) -> PathBuf {
    let root = sketch_layout::resolve_sketch_root(path_or_dir);
    std::fs::canonicalize(&root).unwrap_or(root)
}

fn hash_path_and_tag(path: &Path, tag: Option<&str>) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    crate::engine::platform_fs::normalize_path_key(path).hash(&mut hasher);
    if let Some(t) = tag {
        '\0'.hash(&mut hasher);
        t.hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total: u64 = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    total
}

fn build_dir_last_used(dir: &Path) -> std::time::SystemTime {
    std::fs::metadata(dir.join(BUILD_LAST_USED_FILE))
        .or_else(|_| std::fs::metadata(dir))
        .and_then(|m| m.modified())
        .unwrap_or(std::time::UNIX_EPOCH)
}

pub(crate) fn prune_old_build_dirs_in_root(
    builds_root: &Path,
    active_dir: &Path,
    max_dirs: usize,
    max_bytes: u64,
) -> usize {
    let Ok(entries) = std::fs::read_dir(builds_root) else {
        return 0;
    };
    let active_canon =
        std::fs::canonicalize(active_dir).unwrap_or_else(|_| active_dir.to_path_buf());
    let mut kept_count: usize = 0;
    let mut kept_bytes: u64 = 0;
    let mut candidates: Vec<(PathBuf, std::time::SystemTime, u64)> = Vec::new();

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() || ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let size = dir_size_bytes(&path);
        let canon = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if canon == active_canon || path == active_dir {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(size);
        } else {
            let last_used = build_dir_last_used(&path);
            candidates.push((path, last_used, size));
        }
    }

    candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut removed = 0;
    for (path, _mtime, size) in candidates {
        if kept_count >= max_dirs || kept_bytes.saturating_add(size) > max_bytes {
            if std::fs::remove_dir_all(&path).is_ok() {
                removed += 1;
            }
        } else {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(size);
        }
    }
    removed
}

pub fn resolve_sketch_dir(path_or_dir: &Path) -> PathBuf {
    if path_or_dir.is_dir() {
        return path_or_dir.to_path_buf();
    }
    if let Some(ext) = path_or_dir.extension().and_then(|e| e.to_str()) {
        if matches!(
            ext.to_ascii_lowercase().as_str(),
            "ino" | "cpp" | "c" | "h" | "hpp" | "pde"
        ) {
            if let Some(parent) = path_or_dir.parent() {
                return parent.to_path_buf();
            }
        }
    }
    path_or_dir.to_path_buf()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UploadProgressEntry {
    #[serde(rename = "type")]
    pub msg_type: &'static str,
    pub message: String,
}

pub fn emit_upload_progress(
    app: Option<&AppHandle>,
    window_label: Option<&str>,
    stage: &str,
    msg_type: &str,
    message: &str,
) {
    emit_window_or_app(
        app,
        window_label,
        "upload-progress",
        serde_json::json!({
            "stage": stage,
            "type": msg_type,
            "message": message,
        }),
    );
}

pub fn emit_upload_progress_batch(
    app: Option<&AppHandle>,
    window_label: Option<&str>,
    stage: &str,
    entries: &[UploadProgressEntry],
) {
    if entries.is_empty() {
        return;
    }
    emit_window_or_app(
        app,
        window_label,
        "upload-progress-batch",
        serde_json::json!({
            "stage": stage,
            "entries": entries,
        }),
    );
}

pub struct ToolchainEngine {
    pub(super) arduino_cli_path: PathBuf,
    pub(super) ccache_path: Option<PathBuf>,
    pub(super) ccache_dir: PathBuf,
    pub(super) ccache_bin_dir: PathBuf,
}

impl ToolchainEngine {
    pub fn new() -> Self {
        let home = resolve_home_dir();

        // Locate arduino-cli
        let arduino_cli_path = resolve_arduino_cli();

        // Locate ccache
        let ccache_path = crate::engine::platform::resolve_ccache();

        let cache_base = PathBuf::from(&home).join(".cache").join("flashcode");
        let ccache_dir = cache_base.join("ccache");
        let ccache_bin_dir = cache_base.join("ccache-bin");
        if let Err(e) = std::fs::create_dir_all(&ccache_dir) {
            eprintln!(
                "[ToolchainEngine] Warning: failed to create ccache directory '{}': {}",
                ccache_dir.display(),
                e
            );
        }

        Self {
            arduino_cli_path,
            ccache_path,
            ccache_dir,
            ccache_bin_dir,
        }
    }

    /// Return the persistent sketch cache directory
    pub fn get_sketch_dir() -> PathBuf {
        let home = resolve_home_dir();
        let sketch_dir = PathBuf::from(&home)
            .join(".cache")
            .join("flashcode")
            .join("sketch");
        if let Err(e) = std::fs::create_dir_all(&sketch_dir) {
            eprintln!(
                "[ToolchainEngine] Warning: failed to create sketch directory '{}': {}",
                sketch_dir.display(),
                e
            );
        }
        sketch_dir
    }

    /// Derive a stable staging ID keyed to the logical sketch when saved,
    /// or to the window label for unsaved scratch buffers.
    pub fn staging_id_for_sketch(sketch_path: Option<&Path>, window_label: Option<&str>) -> String {
        if let Some(p) = sketch_path {
            let root = canonical_sketch_root(p);
            return format!("sk_{}", hash_path_and_tag(&root, None));
        }
        let raw_id = window_label.unwrap_or("default");
        raw_id.replace(|c: char| !c.is_alphanumeric() && c != '_', "_")
    }

    /// Return an isolated staging directory for a specific sketch or window/workspace
    pub fn get_staging_dir(id: &str) -> PathBuf {
        let home = resolve_home_dir();
        let safe_id = id.replace(|c: char| !c.is_alphanumeric() && c != '_', "_");
        let staging_dir = PathBuf::from(&home)
            .join(".cache")
            .join("flashcode")
            .join("staging")
            .join(safe_id);
        if let Err(e) = std::fs::create_dir_all(&staging_dir) {
            eprintln!(
                "[ToolchainEngine] Warning: failed to create staging directory '{}': {}",
                staging_dir.display(),
                e
            );
        }
        staging_dir
    }

    /// Return an isolated build output directory per canonical sketch root and FQBN
    pub fn get_build_dir(sketch_path: &Path, fqbn: &str) -> PathBuf {
        let home = resolve_home_dir();
        let sketch_dir = canonical_sketch_root(sketch_path);
        let hash_val = hash_path_and_tag(&sketch_dir, Some(fqbn));

        let build_dir = PathBuf::from(&home)
            .join(".cache")
            .join("flashcode")
            .join("builds")
            .join(hash_val);
        if let Err(e) = std::fs::create_dir_all(&build_dir) {
            eprintln!(
                "[ToolchainEngine] Warning: failed to create build directory '{}': {}",
                build_dir.display(),
                e
            );
        }
        build_dir
    }

    pub(crate) fn touch_build_dir(build_dir: &Path) {
        let marker = build_dir.join(BUILD_LAST_USED_FILE);
        if let Ok(file) = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(marker)
        {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
    }

    pub(crate) fn prune_old_build_dirs(active_dir: &Path) -> usize {
        let builds_root = PathBuf::from(resolve_home_dir())
            .join(".cache")
            .join("flashcode")
            .join("builds");
        prune_old_build_dirs_in_root(
            &builds_root,
            active_dir,
            BUILD_DIR_MAX_COUNT,
            BUILD_DIR_MAX_BYTES,
        )
    }
}

impl Default for ToolchainEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastBuildArtifact {
    pub elf_path: String,
    pub fqbn: String,
}

pub fn find_elf_in_build_dir(build_dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(build_dir).ok()?;
    let mut fallback: Option<PathBuf> = None;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("elf") {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            if name.ends_with(".ino.elf") {
                return Some(p);
            }
            if fallback.is_none() {
                fallback = Some(p);
            }
        }
    }
    fallback
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_sketch_dir_returns_parent_for_source_files() {
        let dir = std::env::temp_dir().join(format!("fc_tc_mod_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ino = dir.join("blink.ino");
        std::fs::write(&ino, "void setup(){}").unwrap();

        assert_eq!(resolve_sketch_dir(&dir), dir);
        assert_eq!(resolve_sketch_dir(&ino), dir);
        assert_eq!(resolve_sketch_dir(&dir.join("helper.cpp")), dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_build_dir_is_deterministic_per_sketch_and_fqbn() {
        let sketch = PathBuf::from("/tmp/fc_sketch_a");
        let a = ToolchainEngine::get_build_dir(&sketch, "esp32:esp32:esp32");
        let b = ToolchainEngine::get_build_dir(&sketch, "esp32:esp32:esp32");
        let c = ToolchainEngine::get_build_dir(&sketch, "arduino:avr:uno");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.is_dir());
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&c);
    }

    #[test]
    fn get_build_dir_isolates_different_sketches_and_matches_across_windows() {
        let root = std::env::temp_dir().join(format!("fc_tc_iso_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sketch_a = root.join("SketchA");
        let nested_a = sketch_a.join("src");
        let sketch_b = root.join("SketchB");
        std::fs::create_dir_all(&nested_a).unwrap();
        std::fs::create_dir_all(&sketch_b).unwrap();
        let ino_a = sketch_a.join("SketchA.ino");
        let helper_a = nested_a.join("helper.cpp");
        let ino_b = sketch_b.join("SketchB.ino");
        std::fs::write(&ino_a, "void setup(){} void loop(){}").unwrap();
        std::fs::write(&helper_a, "int x = 1;").unwrap();
        std::fs::write(&ino_b, "void setup(){} void loop(){}").unwrap();

        let id_main = ToolchainEngine::staging_id_for_sketch(Some(&ino_a), Some("main"));
        let id_win2 = ToolchainEngine::staging_id_for_sketch(Some(&helper_a), Some("win_2"));
        let id_b = ToolchainEngine::staging_id_for_sketch(Some(&ino_b), Some("main"));
        assert_eq!(id_main, id_win2);
        assert_ne!(id_main, id_b);
        assert_ne!(
            ToolchainEngine::staging_id_for_sketch(None, Some("main")),
            ToolchainEngine::staging_id_for_sketch(None, Some("win_2"))
        );

        let build_a1 = ToolchainEngine::get_build_dir(&ino_a, "arduino:avr:uno");
        let build_a2 = ToolchainEngine::get_build_dir(&helper_a, "arduino:avr:uno");
        let build_b = ToolchainEngine::get_build_dir(&ino_b, "arduino:avr:uno");
        assert_eq!(build_a1, build_a2);
        assert_ne!(build_a1, build_b);

        let _ = std::fs::remove_dir_all(&build_a1);
        let _ = std::fs::remove_dir_all(&build_b);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_old_build_dirs_respects_limit_and_skips_active_dir() {
        use std::time::{Duration, SystemTime};
        let root = std::env::temp_dir().join(format!("fc_tc_prune_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let base = SystemTime::now() - Duration::from_secs(600);
        let make_dir = |name: &str, age_secs: u64, payload_len: usize| {
            let d = root.join(name);
            std::fs::create_dir_all(&d).unwrap();
            let marker = d.join(BUILD_LAST_USED_FILE);
            let f = std::fs::File::create(&marker).unwrap();
            f.set_modified(base + Duration::from_secs(age_secs))
                .unwrap();
            if payload_len > 0 {
                std::fs::write(d.join("blob.o"), vec![0u8; payload_len]).unwrap();
            }
            d
        };

        let oldest_active = make_dir("active_oldest", 10, 100);
        let mid = make_dir("mid", 100, 100);
        let newest = make_dir("newest", 200, 100);
        let old = make_dir("old", 50, 100);

        // Max 2 dirs: active_oldest is always kept even though oldest; newest stays; mid & old go.
        let removed = prune_old_build_dirs_in_root(&root, &oldest_active, 2, 10_000);
        assert_eq!(removed, 2);
        assert!(oldest_active.is_dir());
        assert!(newest.is_dir());
        assert!(!mid.exists());
        assert!(!old.exists());

        // Byte cap: keeping newest (100B) + active (100B) exceeds 150B, so newest is evicted.
        let removed_bytes = prune_old_build_dirs_in_root(&root, &oldest_active, 10, 150);
        assert_eq!(removed_bytes, 1);
        assert!(oldest_active.is_dir());
        assert!(!newest.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn find_elf_in_build_dir_prefers_ino_elf() {
        let dir = std::env::temp_dir().join(format!("fc_elf_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        assert!(find_elf_in_build_dir(&dir).is_none());
        std::fs::write(dir.join("bootloader.elf"), b"").unwrap();
        assert_eq!(
            find_elf_in_build_dir(&dir).unwrap().file_name().unwrap(),
            "bootloader.elf"
        );
        std::fs::write(dir.join("sketch.ino.elf"), b"").unwrap();
        assert_eq!(
            find_elf_in_build_dir(&dir).unwrap().file_name().unwrap(),
            "sketch.ino.elf"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
