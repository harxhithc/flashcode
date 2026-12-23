use fs4::fs_std::FileExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub fn lock_file_exclusive(file: &std::fs::File) -> bool {
    file.try_lock_exclusive().is_ok()
}

pub fn unlock_file(file: &std::fs::File) {
    let _ = file.unlock();
}

#[cfg(unix)]
pub fn is_process_alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(not(unix))]
pub fn is_process_alive(pid: u32) -> bool {
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const STILL_ACTIVE: u32 = 259;
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return GetLastError() == ERROR_ACCESS_DENIED;
            }
            let mut exit_code = 0u32;
            let alive =
                GetExitCodeProcess(handle, &mut exit_code) != 0 && exit_code == STILL_ACTIVE;
            CloseHandle(handle);
            alive
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortLockStatus {
    pub port_name: String,
    pub is_locked: bool,
    pub owner_window: Option<String>,
    pub owner_title: Option<String>,
    pub owner_pid: Option<u32>,
    pub is_external_process: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortLockMeta {
    pub pid: u32,
    pub window_label: Option<String>,
    #[serde(alias = "port")]
    pub port_name: String,
    #[serde(alias = "created_at")]
    pub acquired_at_epoch: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TakeoverRequest {
    pub requested_by_pid: u32,
    pub requested_by_window: String,
    pub timestamp: u64,
}

pub fn get_lock_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("flashcode-locks");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        eprintln!(
            "[SerialLock] Warning: failed to create lock directory '{}': {}",
            dir.display(),
            e
        );
    }
    dir
}

fn sanitize_port_filename(port: &str, ext: &str) -> String {
    let trimmed = port.trim();
    let canonical = if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    };
    let sanitized: String = canonical
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect();
    format!("{}.{}", sanitized, ext)
}

pub fn port_to_lock_filename(port: &str) -> String {
    sanitize_port_filename(port, "lock")
}

pub fn port_to_takeover_filename(port: &str) -> String {
    sanitize_port_filename(port, "takeover")
}

pub fn meta_path_for_lock(lock_path: &Path) -> PathBuf {
    lock_path.with_extension("lock.meta")
}

pub fn read_lock_meta(lock_path: &Path) -> Option<PortLockMeta> {
    let meta_path = meta_path_for_lock(lock_path);
    if let Ok(content) = std::fs::read_to_string(&meta_path) {
        if let Ok(meta) = serde_json::from_str::<PortLockMeta>(&content) {
            return Some(meta);
        }
    }
    let content = std::fs::read_to_string(lock_path).ok()?;
    serde_json::from_str::<PortLockMeta>(&content).ok()
}

fn build_lock_meta_json(port: &str, window_label: Option<&str>) -> Option<String> {
    let meta = PortLockMeta {
        pid: std::process::id(),
        window_label: window_label.map(ToString::to_string),
        port_name: port.to_string(),
        acquired_at_epoch: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    };
    serde_json::to_string(&meta).ok()
}

fn write_lock_meta_json(file: &std::fs::File, port: &str, json_str: &str) {
    use std::io::{Seek, SeekFrom, Write};
    let mut f = file;
    if let Err(e) = f
        .seek(SeekFrom::Start(0))
        .and_then(|_| f.set_len(0))
        .and_then(|_| f.write_all(json_str.as_bytes()))
        .and_then(|_| f.flush())
    {
        eprintln!(
            "[SerialLock] Warning: failed to write lock metadata for '{}': {}",
            port, e
        );
    }
}

pub fn write_lock_meta(file: &std::fs::File, port: &str, window_label: Option<&str>) {
    if let Some(json_str) = build_lock_meta_json(port, window_label) {
        write_lock_meta_json(file, port, &json_str);
    }
}

fn write_lock_meta_files(
    file: &std::fs::File,
    lock_path: &Path,
    port: &str,
    window_label: Option<&str>,
) {
    if let Some(json_str) = build_lock_meta_json(port, window_label) {
        write_lock_meta_json(file, port, &json_str);
        if let Err(e) = std::fs::write(meta_path_for_lock(lock_path), json_str.as_bytes()) {
            eprintln!(
                "[SerialLock] Warning: failed to write lock meta sidecar for '{}': {}",
                port, e
            );
        }
    }
}

/// RAII guard for an acquired `fs4` port lockfile. Guarantees unlock + removal on drop.
pub struct PortLockGuard {
    file: Option<std::fs::File>,
    lock_path: PathBuf,
}

impl PortLockGuard {
    pub fn read_meta(&self) -> Option<PortLockMeta> {
        use std::io::{Read, Seek, SeekFrom};
        let mut f = self.file.as_ref()?;
        let _ = f.seek(SeekFrom::Start(0));
        let mut content = String::new();
        f.read_to_string(&mut content).ok()?;
        serde_json::from_str::<PortLockMeta>(&content).ok()
    }

    pub fn update_meta(&self, port: &str, window_label: Option<&str>) {
        if let Some(ref f) = self.file {
            write_lock_meta_files(f, &self.lock_path, port, window_label);
        }
    }
}

impl Drop for PortLockGuard {
    fn drop(&mut self) {
        if let Some(f) = self.file.take() {
            unlock_file(&f);
            drop(f);
        }
        let _ = std::fs::remove_file(&self.lock_path);
        let _ = std::fs::remove_file(meta_path_for_lock(&self.lock_path));
    }
}

/// Cross-platform advisory file lock manager backed by `fs4` and JSON lock metadata.
pub struct PortLockManager {
    lock_dir: PathBuf,
}

impl PortLockManager {
    pub fn new(lock_dir: PathBuf) -> Self {
        if let Err(e) = std::fs::create_dir_all(&lock_dir) {
            eprintln!(
                "[SerialLock] Warning: failed to create lock directory '{}': {}",
                lock_dir.display(),
                e
            );
        }
        Self { lock_dir }
    }

    pub fn system() -> Self {
        Self::new(get_lock_dir())
    }

    pub fn lock_path_for(&self, port: &str) -> PathBuf {
        self.lock_dir.join(port_to_lock_filename(port))
    }

    pub fn try_acquire_guard(
        &self,
        port: &str,
        window_label: Option<&str>,
    ) -> Result<PortLockGuard, (bool, Option<String>)> {
        let lock_path = self.lock_path_for(port);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| {
                (
                    false,
                    Some(format!(
                        "Unable to open lockfile {}: {}",
                        lock_path.display(),
                        e
                    )),
                )
            })?;

        if lock_file_exclusive(&file) {
            write_lock_meta_files(&file, &lock_path, port, window_label);
            return Ok(PortLockGuard {
                file: Some(file),
                lock_path,
            });
        }

        let meta = read_lock_meta(&lock_path);

        if let Some(ref m) = meta {
            if !is_process_alive(m.pid) {
                let _ = std::fs::remove_file(&lock_path);
                let _ = std::fs::remove_file(meta_path_for_lock(&lock_path));
                if let Ok(retry_file) = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .open(&lock_path)
                {
                    if lock_file_exclusive(&retry_file) {
                        write_lock_meta_files(&retry_file, &lock_path, port, window_label);
                        return Ok(PortLockGuard {
                            file: Some(retry_file),
                            lock_path,
                        });
                    }
                }
            }
        }

        let owner_desc = if let Some(m) = meta {
            format!(
                "PID {} ({})",
                m.pid,
                m.window_label.as_deref().unwrap_or("window")
            )
        } else {
            "another FlashCode process".to_string()
        };
        Err((true, Some(owner_desc)))
    }
}

pub fn try_acquire_os_port_lock(
    port: &str,
    window_label: Option<&str>,
) -> Result<PortLockGuard, (bool, Option<String>)> {
    PortLockManager::system().try_acquire_guard(port, window_label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_lock_manager_acquires_writes_meta_and_releases_on_drop() {
        let tmp = std::env::temp_dir().join(format!("flashcode_lock_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let mgr = PortLockManager::new(tmp.clone());

        let guard = mgr
            .try_acquire_guard("/dev/ttyUSB0", Some("main"))
            .expect("should acquire free lock");
        let lock_path = mgr.lock_path_for("/dev/ttyUSB0");
        let meta_path = meta_path_for_lock(&lock_path);
        assert!(lock_path.exists());
        assert!(meta_path.exists());

        let meta = guard
            .read_meta()
            .expect("should read meta from held lock handle");
        assert_eq!(meta.pid, std::process::id());
        assert_eq!(meta.window_label.as_deref(), Some("main"));
        assert_eq!(meta.port_name, "/dev/ttyUSB0");
        assert!(meta.acquired_at_epoch > 0);

        let sidecar_meta =
            read_lock_meta(&lock_path).expect("should read meta via sidecar while locked");
        assert_eq!(sidecar_meta.pid, std::process::id());
        assert_eq!(sidecar_meta.window_label.as_deref(), Some("main"));

        let err = mgr
            .try_acquire_guard("/dev/ttyUSB0", Some("win-2"))
            .err()
            .expect("second handle must contend");
        assert!(err.0);
        assert!(err.1.as_deref().unwrap_or("").contains("main"));

        drop(guard);
        assert!(!lock_path.exists());
        assert!(!meta_path.exists());

        let guard2 = mgr
            .try_acquire_guard("/dev/ttyUSB0", Some("win-2"))
            .expect("should re-acquire after RAII drop");
        drop(guard2);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn port_lock_meta_deserializes_legacy_fields() {
        let legacy = r#"{"pid":1234,"window_label":"main","port":"COM3","created_at":1700000000}"#;
        let meta: PortLockMeta = serde_json::from_str(legacy).unwrap();
        assert_eq!(meta.port_name, "COM3");
        assert_eq!(meta.acquired_at_epoch, 1700000000);
    }

    #[test]
    fn port_lock_manager_reclaims_stale_pid_lockfile() {
        let tmp = std::env::temp_dir().join(format!("flashcode_stale_lock_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let mgr = PortLockManager::new(tmp.clone());

        let stale_meta = PortLockMeta {
            pid: 999_999,
            window_label: Some("crashed_win".to_string()),
            port_name: "/dev/ttyACM0".to_string(),
            acquired_at_epoch: 1_700_000_000,
        };
        std::fs::write(
            mgr.lock_path_for("/dev/ttyACM0"),
            serde_json::to_string(&stale_meta).unwrap(),
        )
        .unwrap();

        let guard = mgr
            .try_acquire_guard("/dev/ttyACM0", Some("main"))
            .expect("should reclaim unlocked/stale lockfile");
        let lock_path = mgr.lock_path_for("/dev/ttyACM0");
        let meta = guard
            .read_meta()
            .expect("should read reclaimed meta from held lock");
        assert_eq!(meta.pid, std::process::id());
        assert_eq!(
            read_lock_meta(&lock_path).map(|m| m.pid),
            Some(std::process::id())
        );
        drop(guard);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
