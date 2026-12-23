use std::path::{Path, PathBuf};
use std::time::Duration;

const RENAME_RETRY_DELAYS_MS: &[u64] = &[20, 40, 80, 160, 320];

/// Strips Windows verbatim prefixes (`\\?\C:\...` -> `C:\...`, `\\?\UNC\...` -> `\\...`)
/// after canonicalization/policy checks so IPC payloads and external CLIs receive normal paths.
pub fn strip_verbatim_prefix_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    let stripped = strip_verbatim_prefix_str(&raw);
    if stripped.len() == raw.len() {
        path.to_path_buf()
    } else {
        PathBuf::from(stripped)
    }
}

/// Normalizes a path string for deterministic internal hashing and equality keys.
pub fn normalize_path_key_for_os(path: &Path, is_windows: bool) -> String {
    let raw = path.to_string_lossy();
    let stripped = strip_verbatim_prefix_str(&raw);
    let forward = stripped.replace('\\', "/");
    if is_windows {
        forward.to_ascii_lowercase()
    } else {
        forward
    }
}

pub fn normalize_path_key(path: &Path) -> String {
    normalize_path_key_for_os(path, cfg!(windows))
}

/// Returns `true` if `file_name` matches a Windows reserved DOS device name (ignoring extension/case).
pub fn is_windows_reserved_name(file_name: &str) -> bool {
    let trimmed = file_name.trim_end_matches([' ', '.']);
    let stem = trimmed.split('.').next().unwrap_or(trimmed);
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    if let Some(num) = upper
        .strip_prefix("COM")
        .or_else(|| upper.strip_prefix("LPT"))
    {
        return matches!(num, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9");
    }
    false
}

/// Returns candidate sidecar filenames for the active OS/architecture (`arduino-cli`, `ccache`).
pub fn sidecar_candidate_names(tool: &str) -> Vec<String> {
    if cfg!(windows) {
        let triple = if cfg!(target_arch = "aarch64") {
            "aarch64-pc-windows-msvc"
        } else {
            "x86_64-pc-windows-msvc"
        };
        vec![
            format!("{tool}.exe"),
            tool.to_string(),
            format!("{tool}-{triple}.exe"),
        ]
    } else {
        let triple = if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") {
                "aarch64-apple-darwin"
            } else {
                "x86_64-apple-darwin"
            }
        } else if cfg!(target_arch = "aarch64") {
            "aarch64-unknown-linux-gnu"
        } else {
            "x86_64-unknown-linux-gnu"
        };
        vec![tool.to_string(), format!("{tool}-{triple}")]
    }
}

/// Resolves candidate Arduino sketchbook roots across Unix and Windows (including OneDrive Documents).
pub fn resolve_sketchbook_candidates(home: &str, user_profile: Option<&str>) -> Vec<PathBuf> {
    let home_path = PathBuf::from(home);
    let mut candidates = vec![
        home_path.join("Arduino"),
        home_path.join("sketchbook"),
        home_path.join("Documents").join("Arduino"),
    ];
    if let Some(profile) = user_profile.map(str::trim).filter(|s| !s.is_empty()) {
        candidates.push(
            PathBuf::from(profile)
                .join("OneDrive")
                .join("Documents")
                .join("Arduino"),
        );
    }
    candidates
}

pub fn resolve_sketchbook_dir() -> PathBuf {
    let home = crate::engine::platform::resolve_home_dir();
    let user_profile = if cfg!(windows) {
        std::env::var("USERPROFILE").ok()
    } else {
        None
    };
    let candidates = resolve_sketchbook_candidates(&home, user_profile.as_deref());
    candidates
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .unwrap_or_else(|| PathBuf::from(home).join("Arduino"))
}

fn is_transient_rename_err(err: &std::io::Error) -> bool {
    if !cfg!(windows) {
        return false;
    }
    err.kind() == std::io::ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(5 | 32))
}

/// Renames `from` -> `to`, retrying briefly on Windows transient antivirus/indexer sharing locks.
pub fn rename_with_retry_op<F>(
    mut op: F,
    delays_ms: &[u64],
    retryable: impl Fn(&std::io::Error) -> bool,
) -> std::io::Result<()>
where
    F: FnMut() -> std::io::Result<()>,
{
    let mut attempt = 0usize;
    loop {
        match op() {
            Ok(()) => return Ok(()),
            Err(err) if attempt < delays_ms.len() && retryable(&err) => {
                std::thread::sleep(Duration::from_millis(delays_ms[attempt]));
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

pub fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    rename_with_retry_op(
        || std::fs::rename(from, to),
        RENAME_RETRY_DELAYS_MS,
        is_transient_rename_err,
    )
}

pub async fn rename_with_retry_async(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0usize;
    loop {
        match tokio::fs::rename(from, to).await {
            Ok(()) => return Ok(()),
            Err(err) if attempt < RENAME_RETRY_DELAYS_MS.len() && is_transient_rename_err(&err) => {
                tokio::time::sleep(Duration::from_millis(RENAME_RETRY_DELAYS_MS[attempt])).await;
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_verbatim_and_normalize_path_key_handle_windows_and_posix() {
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\C:\Users\O'Brien\Blink.ino"),
            r"C:\Users\O'Brien\Blink.ino"
        );
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\UNC\server\share\Blink.ino"),
            r"\\server\share\Blink.ino"
        );
        assert_eq!(
            strip_verbatim_prefix_str("/home/user/Blink.ino"),
            "/home/user/Blink.ino"
        );
        assert_eq!(
            normalize_path_key_for_os(Path::new(r"\\?\C:\Sketch\Main.INO"), true),
            "c:/sketch/main.ino"
        );
        assert_eq!(
            normalize_path_key_for_os(Path::new("/home/User/Main.INO"), false),
            "/home/User/Main.INO"
        );
    }

    #[test]
    fn detects_windows_reserved_device_names() {
        for bad in ["CON", "con.ino", "PRN", "aux.h", "NUL", "COM1", "lpt9.txt"] {
            assert!(is_windows_reserved_name(bad), "expected reserved: {bad}");
        }
        for ok in ["config.h", "console.ino", "COM10", "my_nul.cpp", "sketch"] {
            assert!(!is_windows_reserved_name(ok), "expected safe: {ok}");
        }
    }

    #[test]
    fn rename_with_retry_op_recovers_from_transient_failure() {
        let mut calls = 0usize;
        let res = rename_with_retry_op(
            || {
                calls += 1;
                if calls < 3 {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "locked",
                    ))
                } else {
                    Ok(())
                }
            },
            &[1, 1, 1],
            |e| e.kind() == std::io::ErrorKind::PermissionDenied,
        );
        assert!(res.is_ok());
        assert_eq!(calls, 3);
    }

    #[test]
    fn sketchbook_candidates_include_onedrive_when_profile_present() {
        let dirs = resolve_sketchbook_candidates("/home/dev", Some(r"C:\Users\dev"));
        assert!(dirs
            .iter()
            .any(|p| p.ends_with("OneDrive/Documents/Arduino")
                || p.to_string_lossy().ends_with(r"OneDrive\Documents\Arduino")));
    }
}
