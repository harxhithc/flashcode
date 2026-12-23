use super::engine::{BoardConfigOption, BoardInfo};
use crate::engine::platform::{
    atomic_write_json, managed_arduino_config_path, resolve_app_config_dir,
    resolve_arduino_data_dirs,
};
use crate::engine::toolchain::state::digest_packages_subdir_in_roots;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, OnceLock, RwLock};
use tokio::io::AsyncReadExt;

#[derive(Deserialize)]
struct ListallResponse {
    #[serde(default)]
    boards: Option<Vec<ListallBoard>>,
}

#[derive(Deserialize)]
struct ListallBoard {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    fqbn: Option<String>,
    #[serde(default)]
    platform: Option<ListallPlatform>,
}

#[derive(Deserialize)]
struct ListallPlatform {
    #[serde(default)]
    release: Option<ListallRelease>,
    #[serde(default)]
    metadata: Option<ListallMetadata>,
}

#[derive(Deserialize)]
struct ListallRelease {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct ListallMetadata {
    #[serde(default)]
    id: Option<String>,
}

pub(super) struct SyncChildStdout {
    pub(super) reader: tokio::process::ChildStdout,
    pub(super) handle: tokio::runtime::Handle,
}

impl Read for SyncChildStdout {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.handle.block_on(self.reader.read(buf))
    }
}

/// Streams `arduino-cli board listall --format json` via typed structs so huge
/// unused fields are skipped without building a `serde_json::Value` DOM.
pub(super) fn parse_listall_boards_from_reader<R: Read>(reader: R) -> Option<Vec<BoardInfo>> {
    use crate::engine::board_db::{derive_board_architecture, derive_board_family};
    let parsed: ListallResponse = serde_json::from_reader(BufReader::new(reader)).ok()?;
    let mut out = Vec::new();
    for b in parsed.boards.unwrap_or_default() {
        let (Some(name), Some(fqbn)) = (b.name, b.fqbn) else {
            continue;
        };
        if fqbn.is_empty() {
            continue;
        }
        let family = derive_board_family(&fqbn, &name);
        let arch = derive_board_architecture(&fqbn);
        let platform_name = b
            .platform
            .as_ref()
            .and_then(|p| p.release.as_ref())
            .and_then(|r| r.name.as_deref())
            .unwrap_or(&family)
            .to_string();
        let platform_id = b
            .platform
            .as_ref()
            .and_then(|p| p.metadata.as_ref())
            .and_then(|m| m.id.clone())
            .unwrap_or_else(|| fqbn.split(':').take(2).collect::<Vec<_>>().join(":"));
        out.push(BoardInfo {
            name,
            fqbn,
            architecture: arch,
            family: Some(family),
            platform_name: Some(platform_name),
            platform_id: Some(platform_id),
            is_installed: Some(true),
        });
    }
    Some(out)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct PathFingerprint {
    pub(super) exists: bool,
    pub(super) mtime_nanos: u128,
    pub(super) len: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct BoardsCacheFingerprint {
    pub(super) cli: PathFingerprint,
    pub(super) packages_dirs: Vec<PathFingerprint>,
    pub(super) hardware_digest: String,
    pub(super) managed_config: PathFingerprint,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct BoardsDiskCache {
    pub(super) fingerprint: BoardsCacheFingerprint,
    pub(super) boards: Vec<BoardInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct BoardOptionsDiskCache {
    pub(super) packages_dirs: Vec<PathFingerprint>,
    pub(super) hardware_digest: String,
    pub(super) options: Vec<BoardConfigOption>,
}

static BOARDS_MEM_CACHE: OnceLock<RwLock<Option<BoardsDiskCache>>> = OnceLock::new();
static BOARDS_REFRESH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
static BOARDS_BG_REFRESH_ACTIVE: OnceLock<AtomicBool> = OnceLock::new();

static BOARD_OPTIONS_MEM_CACHE: OnceLock<RwLock<HashMap<String, BoardOptionsDiskCache>>> =
    OnceLock::new();
static BOARD_OPTIONS_LOCKS: OnceLock<
    std::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
> = OnceLock::new();

pub(super) fn boards_mem_cache() -> &'static RwLock<Option<BoardsDiskCache>> {
    BOARDS_MEM_CACHE.get_or_init(|| RwLock::new(None))
}

pub(super) fn boards_refresh_lock() -> &'static tokio::sync::Mutex<()> {
    BOARDS_REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub(super) fn boards_bg_refresh_active() -> &'static AtomicBool {
    BOARDS_BG_REFRESH_ACTIVE.get_or_init(|| AtomicBool::new(false))
}

pub(super) fn board_options_mem_cache() -> &'static RwLock<HashMap<String, BoardOptionsDiskCache>> {
    BOARD_OPTIONS_MEM_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub(super) fn path_fingerprint(path: &Path) -> PathFingerprint {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let mtime_nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            PathFingerprint {
                exists: true,
                mtime_nanos,
                len: if meta.is_file() { meta.len() } else { 0 },
            }
        }
        Err(_) => PathFingerprint {
            exists: false,
            mtime_nanos: 0,
            len: 0,
        },
    }
}

pub(super) fn packages_fingerprint_in_roots(roots: &[PathBuf]) -> (Vec<PathFingerprint>, String) {
    let dirs = roots
        .iter()
        .map(|d| path_fingerprint(&d.join("packages")))
        .collect();
    let digest = digest_packages_subdir_in_roots(roots, "hardware", "platform.txt");
    (dirs, digest)
}

pub(super) fn packages_fingerprint() -> (Vec<PathFingerprint>, String) {
    let roots = resolve_arduino_data_dirs();
    packages_fingerprint_in_roots(&roots)
}

pub(super) fn compute_boards_fingerprint_in_roots(
    cli_path: &Path,
    roots: &[PathBuf],
    managed_config_path: &Path,
) -> BoardsCacheFingerprint {
    let (packages_dirs, hardware_digest) = packages_fingerprint_in_roots(roots);
    BoardsCacheFingerprint {
        cli: path_fingerprint(cli_path),
        packages_dirs,
        hardware_digest,
        managed_config: path_fingerprint(managed_config_path),
    }
}

pub(super) fn compute_boards_fingerprint(cli_path: &Path) -> BoardsCacheFingerprint {
    let roots = resolve_arduino_data_dirs();
    compute_boards_fingerprint_in_roots(cli_path, &roots, &managed_arduino_config_path())
}

pub(super) fn boards_cache_path() -> PathBuf {
    resolve_app_config_dir()
        .join("cache")
        .join("boards_v1.json")
}

pub(super) fn safe_fqbn_filename(base_fqbn: &str) -> String {
    let sanitized: String = base_fqbn
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{}.json", sanitized)
}

pub(super) fn board_options_cache_path(base_fqbn: &str) -> PathBuf {
    resolve_app_config_dir()
        .join("cache")
        .join("board_options")
        .join(safe_fqbn_filename(base_fqbn))
}

pub(super) async fn read_disk_cache<T: DeserializeOwned + Send + 'static>(
    path: PathBuf,
) -> Option<T> {
    tokio::task::spawn_blocking(move || {
        std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<T>(&bytes).ok())
    })
    .await
    .ok()
    .flatten()
}

pub(super) async fn write_disk_cache<T: Serialize + Send + 'static>(path: PathBuf, entry: T) {
    let _ = tokio::task::spawn_blocking(move || {
        let _ = atomic_write_json(&path, &entry);
    })
    .await;
}

pub(super) fn board_options_lock_for(base_fqbn: &str) -> Arc<tokio::sync::Mutex<()>> {
    let locks = BOARD_OPTIONS_LOCKS.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let mut guard = locks.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(
        guard
            .entry(base_fqbn.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
    )
}
