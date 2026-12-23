use crate::engine::perf_trace;
use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::process::{run_captured, ProcessSpec};
use crate::engine::toolchain::state::{digest_packages_subdir_in_roots, PathFingerprint};
use crate::engine::toolchain::ToolchainEngine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const CCACHE_MANIFEST_FILE: &str = ".ccache-bin-manifest.json";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct CcacheStats {
    pub(super) hits_direct: u64,
    pub(super) hits_preprocessed: u64,
    pub(super) misses: u64,
    pub(super) uncacheable: u64,
}

impl CcacheStats {
    pub(super) fn total_hits(self) -> u64 {
        self.hits_direct.saturating_add(self.hits_preprocessed)
    }

    pub(super) fn delta(before: Self, after: Self) -> Self {
        Self {
            hits_direct: after.hits_direct.saturating_sub(before.hits_direct),
            hits_preprocessed: after
                .hits_preprocessed
                .saturating_sub(before.hits_preprocessed),
            misses: after.misses.saturating_sub(before.misses),
            uncacheable: after.uncacheable.saturating_sub(before.uncacheable),
        }
    }
}

pub(super) fn parse_ccache_stats(output: &str) -> Option<CcacheStats> {
    fn first_count(value: &str) -> Option<u64> {
        let token = value.split('/').next()?.trim();
        token.parse::<u64>().ok()
    }

    let mut stats = CcacheStats::default();
    let mut saw_any = false;
    for raw in output.lines() {
        let line = raw.trim();
        if line.starts_with("Successful lookups:") || line.starts_with("Local storage:") {
            break;
        }
        if let Some(rest) = line.strip_prefix("Direct:") {
            if let Some(n) = first_count(rest) {
                stats.hits_direct = n;
                saw_any = true;
            }
        } else if let Some(rest) = line.strip_prefix("Preprocessed:") {
            if let Some(n) = first_count(rest) {
                stats.hits_preprocessed = n;
                saw_any = true;
            }
        } else if let Some(rest) = line.strip_prefix("Misses:") {
            if let Some(n) = first_count(rest) {
                stats.misses = n;
                saw_any = true;
            }
        } else if let Some(rest) = line.strip_prefix("Uncacheable calls:") {
            if let Some(n) = first_count(rest) {
                stats.uncacheable = n;
                saw_any = true;
            }
        }
    }
    saw_any.then_some(stats)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct CcacheSyncManifest {
    ccache_path: PathBuf,
    ccache_mtime_nanos: u128,
    ccache_len: u64,
    tools_digest: String,
    bin_dirs: Vec<PathBuf>,
    sentinel: Option<PathBuf>,
}

impl CcacheSyncManifest {
    fn matches(
        &self,
        ccache_bin_dir: &Path,
        ccache_path: &Path,
        ccache_fp: &PathFingerprint,
        tools_digest: &str,
    ) -> bool {
        if self.ccache_path != ccache_path
            || self.ccache_mtime_nanos != ccache_fp.mtime_nanos
            || self.ccache_len != ccache_fp.len
            || self.tools_digest != tools_digest
            || !ccache_bin_dir.is_dir()
        {
            return false;
        }
        match &self.sentinel {
            Some(sentinel) => sentinel.exists(),
            None => self.bin_dirs.is_empty(),
        }
    }
}

static CCACHE_SYNC_CACHE: OnceLock<Mutex<HashMap<PathBuf, CcacheSyncManifest>>> = OnceLock::new();

#[cfg(any(unix, windows))]
pub(super) fn is_compiler_stem(stem: &str) -> bool {
    stem.ends_with("-gcc")
        || stem.ends_with("-g++")
        || stem.ends_with("-c++")
        || stem == "gcc"
        || stem == "g++"
}

fn read_manifest(ccache_bin_dir: &Path) -> Option<CcacheSyncManifest> {
    let bytes = std::fs::read(ccache_bin_dir.join(CCACHE_MANIFEST_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_manifest(ccache_bin_dir: &Path, manifest: &CcacheSyncManifest) {
    let Ok(bytes) = serde_json::to_vec(manifest) else {
        return;
    };
    let tmp = ccache_bin_dir.join(format!(".ccache-manifest-{}.tmp", std::process::id()));
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = crate::engine::platform_fs::rename_with_retry(
            &tmp,
            &ccache_bin_dir.join(CCACHE_MANIFEST_FILE),
        );
    }
}

impl ToolchainEngine {
    /// Walks installed Arduino `packages/*/tools/**/bin` directories across supplied data roots.
    pub(super) fn discover_package_bin_dirs_in_roots(roots: &[PathBuf]) -> HashSet<PathBuf> {
        let mut discovered_bin_dirs: HashSet<PathBuf> = HashSet::new();

        fn walk_bins(dir: &Path, depth: usize, found: &mut HashSet<PathBuf>) {
            if depth > 4 {
                return;
            }
            if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                            if name == "bin" {
                                found.insert(path);
                            } else if !name.starts_with('.') {
                                walk_bins(&path, depth + 1, found);
                            }
                        }
                    }
                }
            }
        }

        for root in roots {
            let packages_dir = root.join("packages");
            let Ok(vendors) = std::fs::read_dir(&packages_dir) else {
                continue;
            };
            for vendor in vendors.flatten() {
                let tools_dir = vendor.path().join("tools");
                if tools_dir.is_dir() {
                    walk_bins(&tools_dir, 0, &mut discovered_bin_dirs);
                }
            }
        }
        discovered_bin_dirs
    }

    #[cfg(unix)]
    pub(super) fn populate_ccache_symlinks_from_dirs(
        ccache: &Path,
        ccache_bin_dir: &Path,
        bin_dirs: &HashSet<PathBuf>,
    ) -> Option<Option<PathBuf>> {
        use std::os::unix::fs::symlink;

        if std::fs::create_dir_all(ccache_bin_dir).is_err() {
            return None;
        }
        let mut sentinel: Option<PathBuf> = None;

        for bin_dir in bin_dirs {
            if let Ok(entries) = std::fs::read_dir(bin_dir) {
                for entry in entries.flatten() {
                    let target = entry.path();
                    let fname = entry.file_name().to_string_lossy().to_string();
                    let link_path = ccache_bin_dir.join(&fname);
                    let is_compiler = is_compiler_stem(&fname);

                    let _ = std::fs::remove_file(&link_path);
                    if is_compiler {
                        if symlink(ccache, &link_path).is_err() {
                            return None;
                        }
                        if sentinel.is_none() {
                            sentinel = Some(link_path.clone());
                        }
                        let real_link = ccache_bin_dir.join(format!("{}-real", fname));
                        let _ = std::fs::remove_file(&real_link);
                        let _ = symlink(&target, &real_link);
                    } else {
                        let _ = symlink(&target, &link_path);
                    }
                }
            }
        }

        Some(sentinel)
    }

    /// Setup hardlinked (or copied across volumes) ccache masquerade wrappers on Windows without requiring elevation.
    #[cfg(windows)]
    pub(super) fn populate_ccache_symlinks_from_dirs(
        ccache: &Path,
        ccache_bin_dir: &Path,
        bin_dirs: &HashSet<PathBuf>,
    ) -> Option<Option<PathBuf>> {
        fn link_or_copy(src: &Path, dst: &Path) -> bool {
            let _ = std::fs::remove_file(dst);
            std::fs::hard_link(src, dst).is_ok() || std::fs::copy(src, dst).is_ok()
        }

        if !ccache.is_file() || std::fs::create_dir_all(ccache_bin_dir).is_err() {
            return None;
        }
        let mut sentinel: Option<PathBuf> = None;

        for bin_dir in bin_dirs {
            if let Ok(entries) = std::fs::read_dir(bin_dir) {
                for entry in entries.flatten() {
                    let target = entry.path();
                    if !target.is_file() {
                        continue;
                    }
                    let fname = entry.file_name().to_string_lossy().to_string();
                    let lower = fname.to_ascii_lowercase();
                    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
                    let is_compiler = lower.ends_with(".exe") && is_compiler_stem(stem);

                    let link_path = ccache_bin_dir.join(&fname);
                    if is_compiler {
                        if !link_or_copy(ccache, &link_path) {
                            return None;
                        }
                        if sentinel.is_none() {
                            sentinel = Some(link_path.clone());
                        }
                        let orig_stem = fname
                            .strip_suffix(".exe")
                            .or_else(|| fname.strip_suffix(".EXE"))
                            .unwrap_or(&fname);
                        let real_link = ccache_bin_dir.join(format!("{}-real.exe", orig_stem));
                        let _ = link_or_copy(&target, &real_link);
                    } else {
                        let _ = link_or_copy(&target, &link_path);
                    }
                }
            }
        }

        Some(sentinel)
    }

    #[cfg(any(unix, windows))]
    pub(super) fn ensure_ccache_symlinks_with_roots(
        ccache: &Path,
        ccache_bin_dir: &Path,
        roots: &[PathBuf],
    ) -> Option<Vec<PathBuf>> {
        let ccache_fp = PathFingerprint::of(ccache);
        if !ccache_fp.exists {
            return None;
        }
        let tools_digest = digest_packages_subdir_in_roots(roots, "tools", "bin");
        let cache = CCACHE_SYNC_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());

        if let Some(mem) = guard.get(ccache_bin_dir) {
            if mem.matches(ccache_bin_dir, ccache, &ccache_fp, &tools_digest) {
                perf_trace::event(
                    "compile.ccache_sync_cache",
                    "compile",
                    json!({ "hit": "memory" }),
                );
                return Some(mem.bin_dirs.clone());
            }
        }

        if let Some(disk) = read_manifest(ccache_bin_dir) {
            if disk.matches(ccache_bin_dir, ccache, &ccache_fp, &tools_digest) {
                perf_trace::event(
                    "compile.ccache_sync_cache",
                    "compile",
                    json!({ "hit": "disk" }),
                );
                let dirs = disk.bin_dirs.clone();
                guard.insert(ccache_bin_dir.to_path_buf(), disk);
                return Some(dirs);
            }
        }

        perf_trace::event(
            "compile.ccache_sync_cache",
            "compile",
            json!({ "hit": "miss" }),
        );
        let discovered_bin_dirs = Self::discover_package_bin_dirs_in_roots(roots);
        let sentinel =
            Self::populate_ccache_symlinks_from_dirs(ccache, ccache_bin_dir, &discovered_bin_dirs)?;
        let mut sorted_dirs: Vec<PathBuf> = discovered_bin_dirs.into_iter().collect();
        sorted_dirs.sort();
        let manifest = CcacheSyncManifest {
            ccache_path: ccache.to_path_buf(),
            ccache_mtime_nanos: ccache_fp.mtime_nanos,
            ccache_len: ccache_fp.len,
            tools_digest,
            bin_dirs: sorted_dirs.clone(),
            sentinel,
        };
        write_manifest(ccache_bin_dir, &manifest);
        guard.insert(ccache_bin_dir.to_path_buf(), manifest);
        Some(sorted_dirs)
    }

    #[cfg(any(unix, windows))]
    pub(super) fn ensure_ccache_symlinks(&self) -> Option<Vec<PathBuf>> {
        let ccache = self.ccache_path.as_ref()?;
        let roots = resolve_arduino_data_dirs();
        Self::ensure_ccache_symlinks_with_roots(ccache, &self.ccache_bin_dir, &roots)
    }

    #[cfg(not(any(unix, windows)))]
    pub(super) fn ensure_ccache_symlinks(&self) -> Option<Vec<PathBuf>> {
        let _ = (&self.ccache_path, &self.ccache_bin_dir);
        None
    }

    pub(super) async fn read_ccache_stats(&self) -> Option<CcacheStats> {
        let ccache = self.ccache_path.as_ref()?;
        let spec = ProcessSpec::new(ccache)
            .env("CCACHE_DIR", &self.ccache_dir)
            .args(["-s"])
            .timeout(Duration::from_secs(3));
        let out = run_captured(spec).await.ok()?;
        if !out.success {
            return None;
        }
        parse_ccache_stats(&out.stdout).or_else(|| parse_ccache_stats(&out.stderr))
    }
}
