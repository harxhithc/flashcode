pub mod reaper;
pub use reaper::*;

use crate::engine::platform::{resolve_arduino_data_dirs, resolve_home_dir};
use crate::engine::secrets::detect_configured_secret_accounts;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallManifest {
    pub install_type: String,
    pub executable_path: String,
    pub uninstaller_path: Option<String>,
    pub is_deb_package: bool,
    pub deb_packages: Vec<String>,
    pub is_dev_build: bool,
    pub target_paths: Vec<String>,
    pub optional_toolchain_paths: Vec<String>,
    pub keyring_entries: Vec<String>,
    pub protected_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterCapabilities {
    pub os: String,
    pub arch: String,
    pub bundle_type: String,
    pub requires_elevation: bool,
    pub supports_silent_exit_install: bool,
    pub is_dev_build: bool,
}

/// Derives updater package semantics from the active runtime bundle without duplicating OS probes.
pub fn detect_updater_capabilities() -> UpdaterCapabilities {
    let manifest = detect_uninstall_manifest_core(None, false);
    let appimage_env = std::env::var("APPIMAGE").ok().filter(|s| !s.is_empty());

    let bundle_type = if cfg!(target_os = "windows") {
        if manifest.uninstaller_path.is_some() {
            "nsis"
        } else {
            "portable"
        }
    } else if cfg!(target_os = "macos") {
        "app"
    } else if appimage_env.is_some() {
        "appimage"
    } else if manifest.is_deb_package {
        "deb"
    } else {
        "standalone"
    };

    UpdaterCapabilities {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        bundle_type: bundle_type.to_string(),
        requires_elevation: bundle_type == "deb",
        supports_silent_exit_install: matches!(bundle_type, "appimage" | "nsis" | "app"),
        is_dev_build: manifest.is_dev_build,
    }
}

/// Returns true if running from a Cargo dev/target directory or debug build,
/// preventing accidental deletion of workspace development artifacts.
pub fn is_development_build(exe_path: Option<&Path>) -> bool {
    if cfg!(debug_assertions) {
        return true;
    }
    if let Some(p) = exe_path {
        let norm = p.to_string_lossy().replace('\\', "/");
        if norm.contains("/src-tauri/target/") {
            return true;
        }
    }
    false
}

/// POSIX single-quote shell escaping so paths containing spaces or quotes cannot inject commands.
pub fn sh_quote(input: &str) -> String {
    format!("'{}'", input.replace('\'', "'\\''"))
}

fn push_existing_path(list: &mut Vec<String>, path: PathBuf) {
    if path.parent().is_none() {
        return;
    }
    if path.exists() {
        let s = path.to_string_lossy().to_string();
        if !list.contains(&s) {
            list.push(s);
        }
    }
}

fn push_tauri_app_paths(targets: &mut Vec<String>, app: Option<&tauri::AppHandle>) {
    let Some(handle) = app else {
        return;
    };
    use tauri::Manager;
    let resolver = handle.path();
    for dir in [
        resolver.app_data_dir(),
        resolver.app_config_dir(),
        resolver.app_cache_dir(),
        resolver.app_local_data_dir(),
        resolver.app_log_dir(),
    ]
    .into_iter()
    .flatten()
    {
        push_existing_path(targets, dir);
    }
}

pub(crate) fn collect_temp_flashcode_paths(temp_dir: &Path, current_pid: u32) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let self_sh = format!("flashcode_uninstall_{}.sh", current_pid);
    let self_cmd = format!("flashcode_uninstall_{}.cmd", current_pid);

    let locks_dir = temp_dir.join("flashcode-locks");
    if locks_dir.exists() {
        found.push(locks_dir);
    }

    if let Ok(entries) = std::fs::read_dir(temp_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if lower == self_sh || lower == self_cmd {
                continue;
            }
            if lower.starts_with("flashcode_") || lower.starts_with("flashcode-") {
                let p = entry.path();
                if !found.contains(&p) {
                    found.push(p);
                }
            }
        }
    }

    found
}

fn collect_optional_toolchain_paths(home: &str) -> Vec<String> {
    let mut optional = Vec::new();
    let home_path = PathBuf::from(home);

    for data_dir in resolve_arduino_data_dirs() {
        push_existing_path(&mut optional, data_dir);
    }

    for rel in ["Arduino/libraries", "Documents/Arduino/libraries"] {
        push_existing_path(&mut optional, home_path.join(rel));
    }

    optional
}

fn detect_protected_user_paths(home: &str) -> Vec<String> {
    let mut protected = Vec::new();
    let home_path = PathBuf::from(home);

    for rel in ["Arduino", "Documents/Arduino", "sketchbook"] {
        push_existing_path(&mut protected, home_path.join(rel));
    }

    if protected.is_empty() {
        protected.push(home_path.join("Arduino").to_string_lossy().to_string());
    }
    protected
}

#[cfg(unix)]
pub(super) fn is_valid_deb_package_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '+' | '.' | '-'))
}

#[cfg(unix)]
pub(super) fn is_deb_package_installed(pkg: &str) -> bool {
    if !is_valid_deb_package_name(pkg) {
        return false;
    }
    std::process::Command::new("dpkg-query")
        .args(["-W", "-f=${Status}", pkg])
        .output()
        .map(|o| {
            o.status.success()
                && String::from_utf8_lossy(&o.stdout).contains("install ok installed")
        })
        .unwrap_or(false)
}

#[cfg(unix)]
fn detect_installed_deb_packages(
    exe: Option<&Path>,
    is_appimage: bool,
    is_dev: bool,
) -> Vec<String> {
    if is_appimage || is_dev || cfg!(target_os = "macos") {
        return Vec::new();
    }

    let mut packages = Vec::new();

    // Prefer exact package ownership of the running binary when installed in system paths
    if let Some(exe_path) = exe {
        let exe_str = exe_path.to_string_lossy();
        if exe_str.starts_with("/usr/")
            || exe_str.starts_with("/opt/")
            || exe_str.starts_with("/bin/")
        {
            if let Ok(output) = std::process::Command::new("dpkg-query")
                .args(["-S", &exe_str])
                .output()
            {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    for line in stdout.lines() {
                        if let Some((pkg_part, _)) = line.split_once(':') {
                            for candidate in pkg_part.split(',') {
                                let pkg = candidate.trim();
                                if is_deb_package_installed(pkg)
                                    && !packages.iter().any(|p| p == pkg)
                                {
                                    packages.push(pkg.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if packages.is_empty() {
        for pkg in ["flash-code", "flashcode"] {
            if is_deb_package_installed(pkg) && !packages.iter().any(|p| p == pkg) {
                packages.push(pkg.to_string());
            }
        }
    }

    packages
}

pub fn detect_uninstall_manifest() -> UninstallManifest {
    detect_uninstall_manifest_core(None, false)
}

pub fn detect_uninstall_manifest_with_app(app: Option<&tauri::AppHandle>) -> UninstallManifest {
    detect_uninstall_manifest_core(app, true)
}

#[cfg(unix)]
pub(crate) fn detect_uninstall_manifest_core(
    app: Option<&tauri::AppHandle>,
    include_keyring: bool,
) -> UninstallManifest {
    let home = resolve_home_dir();
    let home_path = PathBuf::from(&home);
    let exe = std::env::current_exe().ok();
    let is_dev_build = is_development_build(exe.as_deref());

    let appimage_env = std::env::var("APPIMAGE").ok().filter(|s| !s.is_empty());
    let exe_str = appimage_env
        .clone()
        .or_else(|| exe.as_ref().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_default();

    let deb_packages =
        detect_installed_deb_packages(exe.as_deref(), appimage_env.is_some(), is_dev_build);
    let is_deb_package = !deb_packages.is_empty();

    let install_type = if is_dev_build {
        "Development Build (Protected)".to_string()
    } else if cfg!(target_os = "macos") {
        "macOS Application (.app)".to_string()
    } else if appimage_env.is_some() {
        "Linux AppImage".to_string()
    } else if is_deb_package {
        "Debian / Ubuntu Package (.deb)".to_string()
    } else {
        "Linux Standalone Binary".to_string()
    };

    let mut targets = Vec::new();

    if !is_dev_build {
        if let Some(ref ai) = appimage_env {
            push_existing_path(&mut targets, PathBuf::from(ai));
        } else if cfg!(target_os = "macos") {
            if let Some(ref e) = exe {
                let app_bundle = e
                    .ancestors()
                    .find(|p| p.extension().and_then(|ext| ext.to_str()) == Some("app"));
                if let Some(bundle) = app_bundle {
                    push_existing_path(&mut targets, bundle.to_path_buf());
                } else {
                    push_existing_path(&mut targets, e.clone());
                }
            }
        } else if !is_deb_package {
            if let Some(ref e) = exe {
                // Only self-delete user-local standalone binaries; system paths belong to dpkg
                let s = e.to_string_lossy();
                if !s.starts_with("/usr/") && !s.starts_with("/bin/") && !s.starts_with("/opt/") {
                    push_existing_path(&mut targets, e.clone());
                }
            }
        }
        push_existing_path(&mut targets, home_path.join(".local/bin/flashcode"));

        let user_apps_dir = home_path.join("Applications");
        if let Ok(entries) = std::fs::read_dir(&user_apps_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_lowercase();
                if fname.starts_with("flashcode") && fname.ends_with(".appimage") {
                    push_existing_path(&mut targets, entry.path());
                }
            }
        }
    }

    if cfg!(target_os = "macos") {
        let lib = home_path.join("Library");
        push_existing_path(&mut targets, PathBuf::from("/Applications/FlashCode.app"));
        push_existing_path(
            &mut targets,
            PathBuf::from("/Applications/FlashCode IDE.app"),
        );
        push_existing_path(&mut targets, home_path.join("Applications/FlashCode.app"));
        push_existing_path(
            &mut targets,
            home_path.join("Applications/FlashCode IDE.app"),
        );
        for rel in ["com.flashcode.ide", "FlashCode", "flashcode"] {
            push_existing_path(&mut targets, lib.join("Application Support").join(rel));
            push_existing_path(&mut targets, lib.join("Caches").join(rel));
            push_existing_path(&mut targets, lib.join("Logs").join(rel));
        }
        push_existing_path(&mut targets, lib.join("WebKit/com.flashcode.ide"));
        push_existing_path(&mut targets, lib.join("HTTPStorages/com.flashcode.ide"));
        push_existing_path(
            &mut targets,
            lib.join("Cookies/com.flashcode.ide.binarycookies"),
        );
        push_existing_path(
            &mut targets,
            lib.join("Saved Application State/com.flashcode.ide.savedState"),
        );
        push_existing_path(
            &mut targets,
            lib.join("Preferences/com.flashcode.ide.plist"),
        );
    }

    let xdg_config = std::env::var("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_path.join(".config"));
    let xdg_data = std::env::var("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_path.join(".local/share"));
    let xdg_cache = std::env::var("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_path.join(".cache"));
    let xdg_state = std::env::var("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_path.join(".local/state"));

    // Desktop shortcuts, autostart, & AppImageLauncher desktop entries
    for dir in [
        xdg_data.join("applications"),
        home_path.join("Desktop"),
        xdg_config.join("autostart"),
    ] {
        push_existing_path(&mut targets, dir.join("flashcode.desktop"));
        push_existing_path(&mut targets, dir.join("FlashCode.desktop"));
        push_existing_path(&mut targets, dir.join("flash-code.desktop"));
        push_existing_path(&mut targets, dir.join("com.flashcode.ide.desktop"));
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_lowercase();
                if fname.ends_with(".desktop")
                    && (fname.contains("flashcode") || fname.contains("flash-code"))
                {
                    push_existing_path(&mut targets, entry.path());
                }
            }
        }
    }

    // Icons & MIME entries
    for size in [
        "16x16",
        "32x32",
        "48x48",
        "64x64",
        "128x128",
        "256x256",
        "256x256@2",
        "512x512",
        "scalable",
    ] {
        for name in [
            "flashcode.png",
            "flashcode.svg",
            "flash-code.png",
            "flash-code.svg",
            "com.flashcode.ide.png",
            "com.flashcode.ide.svg",
        ] {
            push_existing_path(
                &mut targets,
                xdg_data
                    .join("icons/hicolor")
                    .join(size)
                    .join("apps")
                    .join(name),
            );
        }
    }
    push_existing_path(
        &mut targets,
        xdg_data.join("mime/application/x-flashcode.xml"),
    );
    push_existing_path(&mut targets, xdg_data.join("mime/packages/flashcode.xml"));

    // App configs, WebKitGTK storage, and caches
    for rel in [
        "flashcode",
        "flashcode-app",
        "FlashCode",
        "com.flashcode.ide",
    ] {
        push_existing_path(&mut targets, xdg_config.join(rel));
    }
    for rel in [
        "com.flashcode.ide",
        "flashcode",
        "FlashCode",
        "flashcode-app",
    ] {
        push_existing_path(&mut targets, xdg_data.join(rel));
    }
    for rel in [
        "flashcode",
        "flashcode-app",
        "FlashCode",
        "flashcode_ccache_bin",
        "com.flashcode.ide",
    ] {
        push_existing_path(&mut targets, xdg_cache.join(rel));
    }
    for rel in ["flashcode", "com.flashcode.ide", "FlashCode"] {
        push_existing_path(&mut targets, xdg_state.join(rel));
    }

    push_tauri_app_paths(&mut targets, app);
    for tmp in collect_temp_flashcode_paths(&std::env::temp_dir(), std::process::id()) {
        push_existing_path(&mut targets, tmp);
    }

    UninstallManifest {
        install_type,
        executable_path: exe_str,
        uninstaller_path: None,
        is_deb_package,
        deb_packages,
        is_dev_build,
        target_paths: targets,
        optional_toolchain_paths: collect_optional_toolchain_paths(&home),
        keyring_entries: if include_keyring {
            detect_configured_secret_accounts()
        } else {
            Vec::new()
        },
        protected_paths: detect_protected_user_paths(&home),
    }
}

#[cfg(windows)]
pub(crate) fn detect_uninstall_manifest_core(
    app: Option<&tauri::AppHandle>,
    include_keyring: bool,
) -> UninstallManifest {
    let home = resolve_home_dir();
    let home_path = PathBuf::from(&home);
    let exe = std::env::current_exe().ok();
    let is_dev_build = is_development_build(exe.as_deref());
    let exe_str = exe
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let mut uninstaller_path: Option<String> = None;
    if !is_dev_build {
        if let Some(ref e) = exe {
            if let Some(dir) = e.parent() {
                for candidate in ["uninstall.exe", "Uninstall.exe"] {
                    let u = dir.join(candidate);
                    if u.exists() {
                        uninstaller_path = Some(u.to_string_lossy().to_string());
                        break;
                    }
                }
            }
        }
    }

    let install_type = if is_dev_build {
        "Development Build (Protected)".to_string()
    } else if uninstaller_path.is_some() {
        "Windows Installer (NSIS)".to_string()
    } else {
        "Windows Standalone Executable".to_string()
    };

    let mut targets = Vec::new();
    if !is_dev_build && uninstaller_path.is_none() {
        if let Some(ref e) = exe {
            push_existing_path(&mut targets, e.clone());
        }
    }

    if let Ok(app_data) = std::env::var("APPDATA") {
        let p = PathBuf::from(&app_data);
        for rel in ["com.flashcode.ide", "flashcode", "FlashCode"] {
            push_existing_path(&mut targets, p.join(rel));
        }
        let start_menu = p.join("Microsoft\\Windows\\Start Menu\\Programs");
        push_existing_path(&mut targets, start_menu.join("FlashCode.lnk"));
        push_existing_path(&mut targets, start_menu.join("FlashCode"));
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data);
        for rel in [
            "com.flashcode.ide",
            "flashcode",
            "FlashCode",
            "Programs\\FlashCode",
        ] {
            push_existing_path(&mut targets, p.join(rel));
        }
    }
    push_existing_path(&mut targets, home_path.join("Desktop\\FlashCode.lnk"));
    push_existing_path(&mut targets, home_path.join(".cache/flashcode"));
    push_existing_path(&mut targets, home_path.join(".config/flashcode"));

    push_tauri_app_paths(&mut targets, app);
    for tmp in collect_temp_flashcode_paths(&std::env::temp_dir(), std::process::id()) {
        push_existing_path(&mut targets, tmp);
    }

    UninstallManifest {
        install_type,
        executable_path: exe_str,
        uninstaller_path,
        is_deb_package: false,
        deb_packages: Vec::new(),
        is_dev_build,
        target_paths: targets,
        optional_toolchain_paths: collect_optional_toolchain_paths(&home),
        keyring_entries: if include_keyring {
            detect_configured_secret_accounts()
        } else {
            Vec::new()
        },
        protected_paths: detect_protected_user_paths(&home),
    }
}
