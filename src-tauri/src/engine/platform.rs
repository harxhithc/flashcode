use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(PartialEq, Eq)]
struct ToolPathCacheKey {
    override_cli: Option<OsString>,
    home: Option<OsString>,
    user_profile: Option<OsString>,
    path: Option<OsString>,
    appdir: Option<OsString>,
    #[cfg(windows)]
    local_app_data: Option<OsString>,
    #[cfg(windows)]
    program_files: Option<OsString>,
    #[cfg(windows)]
    program_files_x86: Option<OsString>,
    #[cfg(windows)]
    program_data: Option<OsString>,
}

impl ToolPathCacheKey {
    fn current() -> Self {
        Self {
            override_cli: std::env::var_os("FLASHCODE_ARDUINO_CLI"),
            home: std::env::var_os("HOME"),
            user_profile: std::env::var_os("USERPROFILE"),
            path: std::env::var_os("PATH"),
            appdir: std::env::var_os("APPDIR"),
            #[cfg(windows)]
            local_app_data: std::env::var_os("LOCALAPPDATA"),
            #[cfg(windows)]
            program_files: std::env::var_os("ProgramFiles"),
            #[cfg(windows)]
            program_files_x86: std::env::var_os("ProgramFiles(x86)"),
            #[cfg(windows)]
            program_data: std::env::var_os("ProgramData"),
        }
    }
}

type CachedToolPath = OnceLock<Mutex<Option<(ToolPathCacheKey, PathBuf)>>>;
static ARDUINO_CLI_CACHE: CachedToolPath = OnceLock::new();
static CCACHE_CACHE: CachedToolPath = OnceLock::new();

fn cached_tool_path(
    cache: &CachedToolPath,
    compute: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    let key = ToolPathCacheKey::current();
    let slot = cache.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((ref cached_key, ref path)) = *guard {
            if *cached_key == key && path.is_file() {
                return Some(path.clone());
            }
        }
    }
    let resolved = compute();
    if let Some(ref p) = resolved {
        if p.is_file() {
            if let Ok(mut guard) = slot.lock() {
                *guard = Some((key, p.clone()));
            }
        }
    }
    resolved
}

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
pub(crate) fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
pub(crate) fn cleanup_sketch_storage_dir(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
    let _ = std::fs::remove_dir_all(resolve_project_storage_dir(dir));
}

/// Resolves the current user's home directory across Unix (`HOME`) and Windows (`USERPROFILE`).
pub fn resolve_home_dir() -> String {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string())
}

/// Returns candidate Arduino15 data directories in priority order for the active OS.
pub fn resolve_arduino_data_dirs() -> Vec<PathBuf> {
    let home = resolve_home_dir();
    let home_path = PathBuf::from(&home);
    #[allow(unused_mut)]
    let mut dirs = vec![home_path.join(".arduino15")];

    #[cfg(target_os = "macos")]
    dirs.insert(0, home_path.join("Library").join("Arduino15"));

    #[cfg(target_os = "windows")]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let win_dir = PathBuf::from(local_app_data).join("Arduino15");
        if !win_dir.as_os_str().is_empty() {
            dirs.insert(0, win_dir);
        }
    }

    dirs
}

/// Searches `PATH` for the first existing file matching any candidate executable name.
pub fn find_executable_on_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Searches a list of candidate directories for the first existing executable matching `names`.
pub fn find_executable_in_dirs(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
    for dir in dirs {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Returns candidate sidecar directories in priority order (bundled exe dir, AppImage, dev binaries).
pub fn resolve_sidecar_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("binaries"));
        }
    }
    if let Ok(appdir) = std::env::var("APPDIR") {
        if !appdir.trim().is_empty() {
            dirs.push(PathBuf::from(appdir).join("usr").join("bin"));
        }
    }
    if cfg!(debug_assertions) {
        dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));
    }
    dirs
}

/// Returns the FlashCode configuration directory (`APPDATA/com.flashcode.ide` on Windows,
/// `$XDG_CONFIG_HOME/flashcode` or `~/.config/flashcode` on Unix).
pub fn resolve_app_config_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(app_data) = std::env::var("APPDATA") {
            if !app_data.trim().is_empty() {
                return PathBuf::from(app_data).join("com.flashcode.ide");
            }
        }
    }
    let home = resolve_home_dir();
    let config_dir = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(home).join(".config"));
    config_dir.join("flashcode")
}

/// Returns a stable, filesystem-safe key for a sketch/project directory.
/// The canonical path is hashed so traces and checkpoints never leak into the
/// user's sketch folder and cannot collide across projects with the same name.
pub fn project_storage_key(sketch_dir: &Path) -> String {
    let canonical = std::fs::canonicalize(sketch_dir).unwrap_or_else(|_| sketch_dir.to_path_buf());
    let normalized = crate::engine::platform_fs::normalize_path_key(&canonical);
    let digest = Sha256::digest(normalized.as_bytes());
    let mut key = String::with_capacity(32);
    for byte in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut key, "{:02x}", byte);
    }
    key
}

/// Returns the app-managed storage directory for a project's internal state
/// (agent traces, filesystem checkpoints, etc.). Stored under the app config
/// directory rather than polluting `<sketch_dir>/.flashcode`.
pub fn resolve_project_storage_dir(sketch_dir: &Path) -> PathBuf {
    resolve_app_config_dir()
        .join("projects")
        .join(project_storage_key(sketch_dir))
}

/// Returns a namespaced app-managed storage directory for a project.
pub fn resolve_project_data_dir(kind: &str, sketch_dir: &Path) -> PathBuf {
    resolve_project_storage_dir(sketch_dir).join(kind)
}

/// Returns the FlashCode-managed `arduino-cli.yaml` configuration path.
pub fn managed_arduino_config_path() -> PathBuf {
    resolve_app_config_dir().join("arduino-cli.yaml")
}

/// Emits a Tauri event to a specific webview window if `window_label` is provided and found,
/// falling back to broadcasting on `app`.
pub fn emit_window_or_app<T: serde::Serialize + Clone>(
    app: Option<&tauri::AppHandle>,
    window_label: Option<&str>,
    event: &str,
    payload: T,
) {
    let Some(app_handle) = app else {
        return;
    };
    use tauri::{Emitter, Manager};
    if let Some(lbl) = window_label {
        if let Some(win) = app_handle.get_webview_window(lbl) {
            let _ = win.emit(event, payload);
            return;
        }
    }
    let _ = app_handle.emit(event, payload);
}

/// Returns the FlashCode-managed persistent core install queue path (`install-queue.json`).
pub fn managed_install_queue_path() -> PathBuf {
    managed_arduino_config_path()
        .parent()
        .map(|p| p.join("install-queue.json"))
        .unwrap_or_else(|| PathBuf::from("install-queue.json"))
}

/// Returns the FlashCode-managed persistent library downloads path (`library-downloads.json`).
pub fn managed_library_downloads_path() -> PathBuf {
    managed_arduino_config_path()
        .parent()
        .map(|p| p.join("library-downloads.json"))
        .unwrap_or_else(|| PathBuf::from("library-downloads.json"))
}

static ATOMIC_TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Writes `value` as JSON via a PID- and sequence-scoped temp file, then atomically renames it
/// over `path`, removing the temp file on any write, flush, or rename failure.
pub fn atomic_write_json<T: serde::Serialize + ?Sized>(
    path: &Path,
    value: &T,
) -> std::io::Result<()> {
    use std::io::{BufWriter, Write};
    use std::sync::atomic::Ordering;

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let seq = ATOMIC_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("cache.json");
    let tmp_path = path.with_file_name(format!("{}.{}.{}.tmp", file_name, std::process::id(), seq));
    let file = std::fs::File::create(&tmp_path)?;
    let mut writer = BufWriter::new(file);
    let write_res = serde_json::to_writer(&mut writer, value)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
        .and_then(|()| writer.flush());
    drop(writer);
    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }
    if let Err(e) = crate::engine::platform_fs::rename_with_retry(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }
    Ok(())
}

/// Locates `arduino-cli` across explicit overrides, bundled Tauri sidecars, OS/user dirs, and `PATH`.
pub fn resolve_arduino_cli() -> PathBuf {
    cached_tool_path(&ARDUINO_CLI_CACHE, resolve_arduino_cli_uncached).unwrap_or_else(|| {
        PathBuf::from(if cfg!(windows) {
            "arduino-cli.exe"
        } else {
            "arduino-cli"
        })
    })
}

fn resolve_arduino_cli_uncached() -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("FLASHCODE_ARDUINO_CLI") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    let sidecar_names = crate::engine::platform_fs::sidecar_candidate_names("arduino-cli");
    let sidecar_refs: Vec<&str> = sidecar_names.iter().map(String::as_str).collect();

    if let Some(found) = find_executable_in_dirs(&resolve_sidecar_dirs(), &sidecar_refs) {
        return Some(found);
    }

    let home = resolve_home_dir();
    #[allow(unused_mut)]
    let mut dirs = vec![PathBuf::from(&home).join(".local").join("bin")];

    #[cfg(windows)]
    {
        dirs.push(PathBuf::from(&home).join("scoop").join("shims"));
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let local = PathBuf::from(&local_app_data);
            dirs.push(local.join("Programs").join("Arduino CLI"));
            dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
            dirs.push(
                local
                    .join("Programs")
                    .join("Arduino IDE")
                    .join("resources")
                    .join("app")
                    .join("lib")
                    .join("backend")
                    .join("resources"),
            );
        }
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            let pf = PathBuf::from(program_files);
            dirs.push(pf.join("Arduino CLI"));
            dirs.push(
                pf.join("Arduino IDE")
                    .join("resources")
                    .join("app")
                    .join("lib")
                    .join("backend")
                    .join("resources"),
            );
        }
        if let Ok(program_files_x86) = std::env::var("ProgramFiles(x86)") {
            dirs.push(PathBuf::from(program_files_x86).join("Arduino CLI"));
        }
        if let Ok(program_data) = std::env::var("ProgramData") {
            dirs.push(PathBuf::from(program_data).join("chocolatey").join("bin"));
        }
    }

    let names: &[&str] = if cfg!(windows) {
        &["arduino-cli.exe", "arduino-cli"]
    } else {
        &["arduino-cli"]
    };

    find_executable_in_dirs(&dirs, names).or_else(|| find_executable_on_path(names))
}

/// Returns `true` when `resolve_arduino_cli()` points to an existing executable on disk or `PATH`.
pub fn is_arduino_cli_available() -> bool {
    resolve_arduino_cli().is_file()
}

/// Locates `ccache` across bundled Tauri sidecars, user-local bins, Windows package managers, and `PATH`.
pub fn resolve_ccache() -> Option<PathBuf> {
    cached_tool_path(&CCACHE_CACHE, resolve_ccache_uncached)
}

fn resolve_ccache_uncached() -> Option<PathBuf> {
    let sidecar_names = crate::engine::platform_fs::sidecar_candidate_names("ccache");
    let sidecar_refs: Vec<&str> = sidecar_names.iter().map(String::as_str).collect();

    if let Some(found) = find_executable_in_dirs(&resolve_sidecar_dirs(), &sidecar_refs) {
        return Some(found);
    }

    let home = resolve_home_dir();
    #[allow(unused_mut)]
    let mut dirs = vec![PathBuf::from(&home).join(".local").join("bin")];

    #[cfg(windows)]
    {
        dirs.push(PathBuf::from(&home).join("scoop").join("shims"));
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            dirs.push(
                PathBuf::from(&local_app_data)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
            );
        }
        if let Ok(program_data) = std::env::var("ProgramData") {
            dirs.push(PathBuf::from(program_data).join("chocolatey").join("bin"));
        }
        dirs.push(PathBuf::from(r"C:\msys64\ucrt64\bin"));
        dirs.push(PathBuf::from(r"C:\msys64\mingw64\bin"));
    }

    let names: &[&str] = if cfg!(windows) {
        &["ccache.exe", "ccache"]
    } else {
        &["ccache"]
    };

    find_executable_in_dirs(&dirs, names).or_else(|| find_executable_on_path(names))
}

/// Returns a `tokio::process::Command` for `arduino-cli` with FlashCode's managed config file applied when present.
pub fn arduino_cli_tokio_command<S: AsRef<OsStr>>(program: S) -> tokio::process::Command {
    let mut cmd = bg_tokio_command(program);
    let cfg_path = managed_arduino_config_path();
    if cfg_path.is_file() {
        cmd.arg("--config-file").arg(cfg_path);
    }
    cmd
}

/// Returns a `tokio::process::Command` configured to suppress console windows on Windows.
pub fn bg_tokio_command<S: AsRef<OsStr>>(program: S) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    apply_no_window_tokio(&mut cmd);
    cmd
}

/// Returns a `std::process::Command` configured to suppress console windows on Windows.
pub fn bg_std_command<S: AsRef<OsStr>>(program: S) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    apply_no_window_std(&mut cmd);
    cmd
}

pub fn apply_no_window_tokio(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub fn apply_no_window_std(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// Terminates a Windows process and all of its descendants (`taskkill /T /F`), hidden from console.
#[cfg(windows)]
pub fn kill_process_tree_win(pid: u32) {
    let _ = bg_std_command("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// Prepends `extra_dirs` to the current `PATH` environment variable using OS-native separators.
pub fn build_prepended_path(extra_dirs: &[PathBuf]) -> Option<std::ffi::OsString> {
    let mut all_dirs: Vec<PathBuf> = extra_dirs
        .iter()
        .filter(|p| !p.as_os_str().is_empty())
        .cloned()
        .collect();
    if let Some(current_path) = std::env::var_os("PATH") {
        all_dirs.extend(std::env::split_paths(&current_path));
    }
    std::env::join_paths(all_dirs).ok()
}

/// Resolves a usable Python 3 interpreter command for OTA (`espota.py`) uploads.
/// On Windows, avoids the Microsoft Store `WindowsApps` stub if `py -3` or a real `python.exe` exists.
pub fn resolve_python_for_ota() -> (String, Vec<String>) {
    #[cfg(windows)]
    {
        if let Some(py_launcher) = find_executable_on_path(&["py.exe", "py"]) {
            if bg_std_command(&py_launcher)
                .args(["-3", "--version"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                return (
                    py_launcher.to_string_lossy().to_string(),
                    vec!["-3".to_string()],
                );
            }
        }
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let candidate = dir.join("python.exe");
                let norm = candidate.to_string_lossy().to_ascii_lowercase();
                if candidate.is_file() && !norm.contains("windowsapps") {
                    return (candidate.to_string_lossy().to_string(), Vec::new());
                }
            }
        }
        ("python".to_string(), Vec::new())
    }
    #[cfg(not(windows))]
    {
        if let Some(py3) = find_executable_on_path(&["python3"]) {
            return (py3.to_string_lossy().to_string(), Vec::new());
        }
        ("python3".to_string(), Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arduino_data_dirs_always_includes_dot_arduino15() {
        let dirs = resolve_arduino_data_dirs();
        assert!(dirs.iter().any(|d| d.ends_with(".arduino15")));
    }

    #[test]
    fn build_prepended_path_preserves_order_and_splits_cleanly() {
        let extra = vec![
            PathBuf::from("flashcode_test_bin_a"),
            PathBuf::from("flashcode_test_bin_b"),
        ];
        let joined = build_prepended_path(&extra).expect("join_paths should succeed");
        let parsed: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parsed[0], PathBuf::from("flashcode_test_bin_a"));
        assert_eq!(parsed[1], PathBuf::from("flashcode_test_bin_b"));
    }

    #[test]
    fn managed_arduino_config_path_ends_with_arduino_cli_yaml() {
        let p = managed_arduino_config_path();
        assert!(p.ends_with("arduino-cli.yaml"));
    }

    #[test]
    fn sidecar_resolution_finds_executable_in_temp_dir() {
        let dir = std::env::temp_dir().join(format!("fc_sidecar_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe_name = if cfg!(windows) {
            "arduino-cli.exe"
        } else {
            "arduino-cli"
        };
        let bin = dir.join(exe_name);
        std::fs::write(&bin, b"stub").unwrap();
        let found = find_executable_in_dirs(std::slice::from_ref(&dir), &[exe_name]);
        assert_eq!(found, Some(bin));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
