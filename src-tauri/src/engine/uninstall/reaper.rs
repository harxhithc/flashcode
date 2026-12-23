#[cfg(test)]
use super::{detect_updater_capabilities, is_development_build};
#[cfg(unix)]
use super::{is_deb_package_installed, is_valid_deb_package_name};
use super::{sh_quote, UninstallManifest};
use crate::engine::platform::resolve_home_dir;
#[cfg(test)]
use std::path::Path;
use std::process::Stdio;

/// Purges installed Debian packages synchronously via `pkexec` BEFORE the app exits.
/// Returns a clear error if authentication is cancelled, `pkexec` is unavailable,
/// or `apt-get`/`dpkg` fails, so the app stays open and user data is not wiped prematurely.
#[cfg(unix)]
pub fn purge_deb_packages_with_pkexec(packages: &[String]) -> Result<(), String> {
    if packages.is_empty() {
        return Ok(());
    }
    for pkg in packages {
        if !is_valid_deb_package_name(pkg) {
            return Err(format!("Invalid Debian package name: {}", pkg));
        }
    }

    let mut cmd = std::process::Command::new("pkexec");
    cmd.arg("/bin/sh")
        .arg("-ec")
        .arg("export DEBIAN_FRONTEND=noninteractive; for pkg in \"$@\"; do apt-get purge -y \"$pkg\" || dpkg --purge \"$pkg\"; done")
        .arg("flashcode-uninstaller");
    for pkg in packages {
        cmd.arg(pkg);
    }

    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!(
                "Graphical authentication helper (pkexec) is not installed. Uninstall manually with:\n  sudo apt-get purge -y {}",
                packages.join(" ")
            )
        } else {
            format!("Failed to launch administrator authentication prompt: {}", e)
        }
    })?;

    if !output.status.success() {
        let code = output.status.code();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let lower = stderr.to_lowercase();

        if code == Some(126) || lower.contains("dismiss") || lower.contains("cancel") {
            return Err(
                "Administrator authentication was cancelled. FlashCode was not uninstalled."
                    .to_string(),
            );
        }
        if code == Some(127) && lower.contains("not authorized") {
            return Err(
                "Administrator authorization failed. FlashCode was not uninstalled.".to_string(),
            );
        }

        let detail = if stderr.is_empty() {
            format!("exit status {:?}", code)
        } else {
            stderr
        };
        return Err(format!(
            "Failed to uninstall system package ({}): {}",
            packages.join(", "),
            detail
        ));
    }

    let remaining: Vec<String> = packages
        .iter()
        .filter(|pkg| is_deb_package_installed(pkg))
        .cloned()
        .collect();
    if !remaining.is_empty() {
        return Err(format!(
            "System package ({}) is still installed after removal. Please run: sudo apt-get purge -y {}",
            remaining.join(", "),
            remaining.join(" ")
        ));
    }

    Ok(())
}

pub fn build_unix_uninstall_script(pid: u32, manifest: &UninstallManifest) -> String {
    let mut lines = vec![
        "#!/bin/sh".to_string(),
        format!("TARGET_PID={}", pid),
        "i=0".to_string(),
        "while [ \"$i\" -lt 150 ]; do".to_string(),
        "  if ! kill -0 \"$TARGET_PID\" 2>/dev/null; then".to_string(),
        "    break".to_string(),
        "  fi".to_string(),
        "  sleep 0.1".to_string(),
        "  i=$((i + 1))".to_string(),
        "done".to_string(),
        "sleep 0.2".to_string(),
    ];

    for path in &manifest.target_paths {
        if cfg!(target_os = "macos") && path.ends_with(".app") {
            let quoted = sh_quote(path);
            lines.push(format!(
                "if [ -e {q} ]; then (command -v osascript >/dev/null 2>&1 && osascript -e \"tell application \\\"Finder\\\" to delete POSIX file \\\"{p}\\\"\" >/dev/null 2>&1) || rm -rf {q} 2>/dev/null || true; fi",
                q = quoted,
                p = path.replace('\"', "\\\"")
            ));
        } else {
            lines.push(format!("rm -rf {} 2>/dev/null || true", sh_quote(path)));
        }
    }

    let home = resolve_home_dir();
    let xdg_data =
        std::env::var("XDG_DATA_HOME").unwrap_or_else(|_| format!("{}/.local/share", home));
    let apps_dir = format!("{}/applications", xdg_data);
    let mime_dir = format!("{}/mime", xdg_data);
    let icons_dir = format!("{}/icons/hicolor", xdg_data);

    lines.push(format!(
        "command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database {} >/dev/null 2>&1 || true",
        sh_quote(&apps_dir)
    ));
    lines.push(format!(
        "command -v update-mime-database >/dev/null 2>&1 && update-mime-database {} >/dev/null 2>&1 || true",
        sh_quote(&mime_dir)
    ));
    lines.push(format!(
        "command -v gtk-update-icon-cache >/dev/null 2>&1 && [ -d {d} ] && gtk-update-icon-cache -f -t {d} >/dev/null 2>&1 || true",
        d = sh_quote(&icons_dir)
    ));
    lines.push("rm -f \"$0\"".to_string());

    lines.join("\n") + "\n"
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn validate_windows_batch_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Windows uninstall path cannot be empty.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '"' | '\r' | '\n' | '|' | '^' | '<' | '>' | '%' | '!'))
    {
        return Err(format!(
            "Unsafe characters in Windows uninstall path '{}'.",
            raw
        ));
    }
    Ok(trimmed.replace('/', "\\"))
}

#[cfg(windows)]
pub fn build_windows_uninstall_script(
    pid: u32,
    manifest: &UninstallManifest,
) -> Result<String, String> {
    let mut lines = vec![
        "@echo off".to_string(),
        format!("set \"TARGET_PID={}\"", pid),
        "set /a COUNT=0".to_string(),
        ":waitloop".to_string(),
        "tasklist /FI \"PID eq %TARGET_PID%\" 2>nul | find \"%TARGET_PID%\" >nul".to_string(),
        "if errorlevel 1 goto cleanup".to_string(),
        "set /a COUNT+=1".to_string(),
        "if %COUNT% GEQ 100 goto cleanup".to_string(),
        "ping -n 2 127.0.0.1 >nul".to_string(),
        "goto waitloop".to_string(),
        ":cleanup".to_string(),
        "ping -n 2 127.0.0.1 >nul".to_string(),
    ];

    if let Some(ref uninstaller) = manifest.uninstaller_path {
        let safe_uninstaller = validate_windows_batch_path(uninstaller)?;
        let install_dir_opt = std::path::Path::new(&safe_uninstaller)
            .parent()
            .and_then(|p| p.to_str())
            .filter(|s| !s.is_empty());
        // `_?=` keeps NSIS synchronous instead of spawning a detached temp `Au_.exe` copy;
        // expanding via `set "..."` keeps `&` (e.g. `R&D` usernames) literal in cmd.exe.
        if let Some(dir) = install_dir_opt {
            lines.push(format!("set \"FC_UNINSTALL_DIR={}\"", dir));
            lines.push(format!(
                "if exist \"{}\" start /wait \"\" \"{}\" /S _?=%FC_UNINSTALL_DIR%",
                safe_uninstaller, safe_uninstaller
            ));
        } else {
            lines.push(format!(
                "if exist \"{}\" start /wait \"\" \"{}\" /S",
                safe_uninstaller, safe_uninstaller
            ));
        }
        lines.push("ping -n 3 127.0.0.1 >nul".to_string());
    }

    for path in &manifest.target_paths {
        let p = validate_windows_batch_path(path)?;
        lines.push(format!("if exist \"{}\" (", p));
        lines.push(format!("  rmdir /s /q \"{}\" 2>nul", p));
        lines.push(format!("  del /f /q \"{}\" 2>nul", p));
        lines.push(")".to_string());
    }

    lines.push("reg delete \"HKCU\\Software\\com.flashcode.ide\" /f >nul 2>&1".to_string());
    lines.push("reg delete \"HKCU\\Software\\FlashCode\" /f >nul 2>&1".to_string());
    lines.push("del /f /q \"%~f0\" >nul 2>&1".to_string());
    Ok(lines.join("\r\n") + "\r\n")
}

#[cfg(unix)]
pub fn spawn_detached_uninstall(manifest: &UninstallManifest) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;

    let pid = std::process::id();
    let script_path = std::env::temp_dir().join(format!("flashcode_uninstall_{}.sh", pid));
    let script = build_unix_uninstall_script(pid, manifest);

    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to prepare uninstall script: {}", e))?;
    let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700));

    let mut cmd = std::process::Command::new("sh");
    cmd.arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to launch detached uninstaller: {}", e))?;
    Ok(())
}

#[cfg(windows)]
pub fn spawn_detached_uninstall(manifest: &UninstallManifest) -> Result<(), String> {
    use crate::engine::platform::CREATE_NO_WINDOW;
    use std::os::windows::process::CommandExt;

    const DETACHED_PROCESS: u32 = 0x0000_0008;

    let pid = std::process::id();
    let script_path = std::env::temp_dir().join(format!("flashcode_uninstall_{}.cmd", pid));
    let script = build_windows_uninstall_script(pid, manifest)?;

    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to prepare Windows uninstall script: {}", e))?;

    std::process::Command::new("cmd")
        .args(["/C", &script_path.to_string_lossy()])
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to launch Windows uninstaller: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sh_quote_escapes_single_quotes_safely() {
        assert_eq!(sh_quote("/tmp/my app's dir"), "'/tmp/my app'\\''s dir'");
    }

    #[test]
    fn detects_dev_build_correctly() {
        assert!(is_development_build(Some(Path::new(
            "/repo/src-tauri/target/release/flashcode"
        ))));
        assert!(is_development_build(Some(Path::new(
            "C:\\work\\src-tauri\\target\\debug\\flashcode.exe"
        ))));
    }

    #[test]
    fn builds_valid_unix_uninstall_script() {
        let manifest = UninstallManifest {
            install_type: "Linux AppImage".to_string(),
            executable_path: "/home/user/FlashCode (1).AppImage".to_string(),
            uninstaller_path: None,
            is_deb_package: false,
            deb_packages: Vec::new(),
            is_dev_build: false,
            target_paths: vec![
                "/home/user/FlashCode (1).AppImage".to_string(),
                "/home/user/.cache/flashcode".to_string(),
            ],
            optional_toolchain_paths: vec!["/home/user/.arduino15".to_string()],
            keyring_entries: vec!["groq".to_string()],
            protected_paths: vec!["/home/user/Arduino".to_string()],
        };
        let script = build_unix_uninstall_script(4242, &manifest);
        assert!(script.contains("TARGET_PID=4242"));
        assert!(script.contains("'/home/user/FlashCode (1).AppImage'"));
        assert!(script.contains("rm -f \"$0\""));
        assert!(!script.contains("pkexec"));
    }

    #[cfg(unix)]
    #[test]
    fn validates_deb_package_names_strictly() {
        assert!(is_valid_deb_package_name("flash-code"));
        assert!(is_valid_deb_package_name("flashcode"));
        assert!(!is_valid_deb_package_name(""));
        assert!(!is_valid_deb_package_name("flash-code; rm -rf /"));
        assert!(!is_valid_deb_package_name("FlashCode"));
    }

    #[test]
    fn updater_capabilities_respect_platform_and_elevation_invariants() {
        let caps = detect_updater_capabilities();
        assert!(!caps.os.is_empty());
        assert!(!caps.arch.is_empty());
        assert!(!caps.bundle_type.is_empty());
        if caps.bundle_type == "deb" {
            assert!(caps.requires_elevation);
            assert!(!caps.supports_silent_exit_install);
        }
    }

    #[test]
    fn windows_batch_path_validator_rejects_shell_metacharacters() {
        assert_eq!(
            validate_windows_batch_path("C:/Users/Test/FlashCode").unwrap(),
            "C:\\Users\\Test\\FlashCode"
        );
        // `&` is valid inside double-quoted cmd.exe paths (e.g. `R&D` usernames).
        assert_eq!(
            validate_windows_batch_path(r"C:\Users\R&D\FlashCode").unwrap(),
            r"C:\Users\R&D\FlashCode"
        );
        assert!(validate_windows_batch_path("C:\\bad\"path").is_err());
        assert!(validate_windows_batch_path("C:\\bad|calc.exe").is_err());
        assert!(validate_windows_batch_path("C:\\bad%TEMP%").is_err());
        assert!(validate_windows_batch_path("C:\\bad!VAR!").is_err());
        assert!(validate_windows_batch_path("C:\\bad\ncmd").is_err());
    }

    #[test]
    fn detect_uninstall_manifest_protects_dev_build_and_user_sketchbook() {
        let manifest = super::super::detect_uninstall_manifest();
        assert!(manifest.is_dev_build);
        assert!(manifest.install_type.contains("Development Build"));
        assert!(!manifest.protected_paths.is_empty());
        assert!(manifest
            .protected_paths
            .iter()
            .any(|p| p.ends_with("Arduino") || p.ends_with("Documents")));
    }

    #[test]
    fn collect_temp_flashcode_paths_finds_locks_and_excludes_self_reaper() {
        let root =
            std::env::temp_dir().join(format!("flashcode_uninstall_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("flashcode-locks")).unwrap();
        std::fs::write(root.join("flashcode-tauri-local-123.json"), "{}").unwrap();
        std::fs::write(root.join("flashcode_uninstall_9999.sh"), "#!/bin/sh").unwrap();
        std::fs::write(root.join("unrelated.txt"), "keep").unwrap();

        let paths = super::super::collect_temp_flashcode_paths(&root, 9999);
        assert!(paths.contains(&root.join("flashcode-locks")));
        assert!(paths.contains(&root.join("flashcode-tauri-local-123.json")));
        assert!(!paths.contains(&root.join("flashcode_uninstall_9999.sh")));
        assert!(!paths.contains(&root.join("unrelated.txt")));

        let _ = std::fs::remove_dir_all(&root);
    }
}
