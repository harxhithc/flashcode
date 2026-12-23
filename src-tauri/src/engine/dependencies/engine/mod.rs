mod auto_install;
mod resolve;

use super::core_headers::{CORE_BUILTIN_HEADERS, CORE_PREFIXES};
use super::{DependencyEngine, InstalledLibrary};
use crate::engine::library_scan::read_library_properties;
use crate::engine::platform::{managed_arduino_config_path, resolve_home_dir};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

pub(crate) type InstalledDirFingerprint = (u128, Vec<(String, Option<(u128, u64)>)>);
pub(crate) type InstalledDirsFingerprint = Vec<(PathBuf, Option<InstalledDirFingerprint>)>;

struct DirInstalledCache {
    fp: InstalledDirFingerprint,
    libs: Vec<(InstalledLibrary, PathBuf)>,
}

static DISK_INSTALLED_CACHE: LazyLock<Mutex<HashMap<PathBuf, DirInstalledCache>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn mtime_nanos(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub(crate) fn installed_dir_fingerprint(libraries_dir: &Path) -> Option<InstalledDirFingerprint> {
    let dir_meta = fs::metadata(libraries_dir).ok()?;
    if !dir_meta.is_dir() {
        return None;
    }
    let dir_mtime = mtime_nanos(&dir_meta);
    let mut children = Vec::new();
    if let Ok(entries) = fs::read_dir(libraries_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let props_sig = fs::metadata(path.join("library.properties"))
                .ok()
                .filter(|m| m.is_file())
                .map(|m| (mtime_nanos(&m), m.len()));
            children.push((name, props_sig));
        }
    }
    children.sort_by(|a, b| a.0.cmp(&b.0));
    Some((dir_mtime, children))
}

fn parse_managed_user_libraries_dir() -> Option<PathBuf> {
    let cfg = managed_arduino_config_path();
    let raw = fs::read_to_string(cfg).ok()?;
    let mut in_dirs = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with("directories:") {
            in_dirs = true;
            continue;
        }
        if in_dirs {
            if let Some(rest) = trimmed.strip_prefix("user:") {
                let cleaned = rest.trim().trim_matches('\'').trim_matches('"').trim();
                if !cleaned.is_empty() {
                    return Some(PathBuf::from(cleaned).join("libraries"));
                }
            } else if !line.starts_with(' ') && !line.starts_with('\t') {
                in_dirs = false;
            }
        }
    }
    None
}

pub(crate) fn resolve_user_libraries_dirs() -> Vec<PathBuf> {
    let home = PathBuf::from(resolve_home_dir());
    let mut dirs = Vec::new();
    if let Some(managed) = parse_managed_user_libraries_dir() {
        dirs.push(managed);
    }
    for candidate in [
        home.join("Arduino").join("libraries"),
        home.join("Documents").join("Arduino").join("libraries"),
    ] {
        if !dirs.iter().any(|d| d == &candidate) {
            dirs.push(candidate);
        }
    }
    dirs
}

impl DependencyEngine {
    /// Built-in / platform-core headers that belong to the compiler SDK or Arduino/ESP cores.
    pub fn is_builtin_core_header(header: &str) -> bool {
        let normalized = header.trim().replace('\\', "/");
        if normalized.is_empty() {
            return true;
        }
        let lower = normalized.to_ascii_lowercase();
        if CORE_PREFIXES.iter().any(|p| lower.starts_with(p)) {
            return true;
        }
        CORE_BUILTIN_HEADERS
            .iter()
            .any(|&h| h.eq_ignore_ascii_case(&normalized))
    }

    /// Reads installed user libraries directly from `<libraries_dir>/*/library.properties`
    /// along with each folder path, avoiding blocking on `arduino-cli` index initialization.
    pub(crate) fn scan_disk_libraries_with_paths(
        libraries_dir: &Path,
    ) -> Vec<(InstalledLibrary, PathBuf)> {
        let Ok(entries) = fs::read_dir(libraries_dir) else {
            return Vec::new();
        };
        let mut libs = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let props = read_library_properties(&path);
            if let Some(lib_name) = props.get("name").filter(|n| !n.is_empty()) {
                let version = props.get("version").cloned().unwrap_or_default();
                libs.push((
                    InstalledLibrary {
                        name: lib_name.clone(),
                        version,
                        location: "user".to_string(),
                    },
                    path,
                ));
            }
        }
        libs
    }

    /// Reads installed user libraries using a per-directory `mtime_nanos` + `library.properties`
    /// fingerprint cache so repeated scans avoid re-opening property files.
    pub(crate) fn cached_disk_libraries_with_paths(
        libraries_dir: &Path,
    ) -> (
        Option<InstalledDirFingerprint>,
        Vec<(InstalledLibrary, PathBuf)>,
    ) {
        let Some(fp) = installed_dir_fingerprint(libraries_dir) else {
            if let Ok(mut guard) = DISK_INSTALLED_CACHE.lock() {
                guard.remove(libraries_dir);
            }
            return (None, Vec::new());
        };
        if let Ok(guard) = DISK_INSTALLED_CACHE.lock() {
            if let Some(cached) = guard.get(libraries_dir) {
                if cached.fp == fp {
                    return (Some(fp), cached.libs.clone());
                }
            }
        }
        let libs = Self::scan_disk_libraries_with_paths(libraries_dir);
        if let Ok(mut guard) = DISK_INSTALLED_CACHE.lock() {
            guard.insert(
                libraries_dir.to_path_buf(),
                DirInstalledCache {
                    fp: fp.clone(),
                    libs: libs.clone(),
                },
            );
        }
        (Some(fp), libs)
    }

    pub(crate) fn installed_dirs_fingerprint() -> InstalledDirsFingerprint {
        resolve_user_libraries_dirs()
            .into_iter()
            .map(|dir| {
                let fp = installed_dir_fingerprint(&dir);
                (dir, fp)
            })
            .collect()
    }

    pub(crate) fn list_installed_with_paths_cached(
    ) -> (InstalledDirsFingerprint, Vec<(InstalledLibrary, PathBuf)>) {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut dirs_fp = Vec::new();
        for dir in resolve_user_libraries_dirs() {
            let (fp, libs) = Self::cached_disk_libraries_with_paths(&dir);
            dirs_fp.push((dir, fp));
            for (lib, path) in libs {
                let key = lib.name.to_ascii_lowercase();
                if seen.insert(key) {
                    out.push((lib, path));
                }
            }
        }
        (dirs_fp, out)
    }

    pub(crate) fn invalidate_disk_installed_cache() {
        if let Ok(mut guard) = DISK_INSTALLED_CACHE.lock() {
            guard.clear();
        }
    }

    /// List user libraries currently installed on disk across configured Arduino library folders.
    pub fn list_installed() -> Vec<InstalledLibrary> {
        Self::list_installed_with_paths_cached()
            .1
            .into_iter()
            .map(|(lib, _)| lib)
            .collect()
    }
}
