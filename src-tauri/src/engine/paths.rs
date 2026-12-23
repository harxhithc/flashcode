use crate::engine::error::AppError;
use crate::engine::platform::resolve_home_dir;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Canonical Arduino/C/C++ sketch source file extensions (lowercase, without leading dot).
pub const SKETCH_EXTENSIONS: &[&str] = &["ino", "cpp", "c", "h", "hpp", "pde"];

/// Returns `true` if `ext` (case-insensitive, without leading dot) is a recognized sketch source extension.
pub fn is_sketch_source_ext(ext: &str) -> bool {
    let lower = ext.to_ascii_lowercase();
    SKETCH_EXTENSIONS.contains(&lower.as_str())
}

/// Recursively collects sketch source files under `root` up to `max_depth`, skipping `build`, `.git`,
/// `node_modules`, and hidden directories, and enforcing that canonical paths remain inside `root`.
/// Returns `(canonical_path, unix_relative_path)` pairs.
pub fn collect_sketch_sources(root: &Path, max_depth: usize) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let Ok(canon_root) = fs::canonicalize(root) else {
        return out;
    };
    collect_sketch_sources_inner(&canon_root, &canon_root, 0, max_depth, &mut out);
    out
}

fn collect_sketch_sources_inner(
    root: &Path,
    current: &Path,
    depth: usize,
    max_depth: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > max_depth {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() && !path.is_symlink() {
            if name == "build" || name == ".git" || name == "node_modules" || name.starts_with('.')
            {
                continue;
            }
            collect_sketch_sources_inner(root, &path, depth + 1, max_depth, out);
        } else if path.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default();
            if is_sketch_source_ext(ext) {
                if let Ok(canon) = fs::canonicalize(&path) {
                    if canon.starts_with(root) {
                        if let Ok(rel) = canon.strip_prefix(root) {
                            let rel_str = rel.to_string_lossy().replace('\\', "/");
                            out.push((canon, rel_str));
                        }
                    }
                }
            }
        }
    }
}

fn normalize_for_prefix_check(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let forward = stripped.replace('\\', "/");
    let trimmed = if forward.len() > 1 {
        forward.trim_end_matches('/')
    } else {
        forward.as_str()
    };
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn matches_dir_prefix(normalized_path: &str, prefix: &str) -> bool {
    if prefix.is_empty() {
        return false;
    }
    normalized_path == prefix
        || (normalized_path.starts_with(prefix)
            && normalized_path.as_bytes().get(prefix.len()) == Some(&b'/'))
}

pub fn is_forbidden_system_path(canonical: &Path) -> bool {
    let normalized = normalize_for_prefix_check(canonical);
    let unix_blocked = [
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/etc",
        "/proc",
        "/sys",
        "/dev",
        "/boot",
        "/var/run",
        "/root/.ssh",
    ];
    if unix_blocked
        .iter()
        .any(|p| matches_dir_prefix(&normalized, p))
    {
        return true;
    }

    #[cfg(windows)]
    {
        let mut win_blocked = vec![
            "c:/windows".to_string(),
            "c:/program files".to_string(),
            "c:/program files (x86)".to_string(),
            "c:/programdata".to_string(),
        ];
        for var in [
            "SystemRoot",
            "WINDIR",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramData",
        ] {
            if let Ok(val) = std::env::var(var) {
                let p = Path::new(&val);
                let norm = normalize_for_prefix_check(p);
                if !norm.is_empty() {
                    win_blocked.push(norm);
                }
                if let Ok(canon) = fs::canonicalize(p) {
                    win_blocked.push(normalize_for_prefix_check(&canon));
                }
            }
        }
        if let Ok(app_data) = std::env::var("APPDATA") {
            let cfg_dir = Path::new(&app_data).join("com.flashcode.ide");
            win_blocked.push(normalize_for_prefix_check(&cfg_dir));
            if let Ok(canon) = fs::canonicalize(&cfg_dir) {
                win_blocked.push(normalize_for_prefix_check(&canon));
            }
        }
        if win_blocked
            .iter()
            .any(|p| matches_dir_prefix(&normalized, p))
        {
            return true;
        }
    }

    let home = resolve_home_dir();
    if !home.is_empty() {
        for sensitive in [
            ".ssh",
            ".gnupg",
            ".aws",
            ".kube",
            ".docker",
            ".config/flashcode",
            ".bashrc",
            ".bash_profile",
            ".zshrc",
            ".profile",
        ] {
            let sensitive_path = Path::new(&home).join(sensitive);
            let norm_sensitive = normalize_for_prefix_check(&sensitive_path);
            if matches_dir_prefix(&normalized, &norm_sensitive) {
                return true;
            }
            if let Ok(canon_sensitive) = fs::canonicalize(&sensitive_path) {
                let norm_canon = normalize_for_prefix_check(&canon_sensitive);
                if matches_dir_prefix(&normalized, &norm_canon) {
                    return true;
                }
            }
        }
    }
    false
}

/// Validates and canonicalizes a user-supplied file path against traversal (`..`)
/// and restricted OS/credential directories without creating directories on disk.
pub fn validate_safe_user_path(raw: &str, must_exist: bool) -> Result<PathBuf, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("File path cannot be empty".into()));
    }
    if trimmed.contains('\0') {
        return Err(AppError::InvalidInput(
            "File path cannot contain null bytes".into(),
        ));
    }

    let path = Path::new(trimmed);
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(AppError::InvalidInput(
            "Relative '..' path traversal components are not allowed".into(),
        ));
    }
    #[cfg(windows)]
    if path.components().any(|c| {
        matches!(c, Component::Normal(seg) if crate::engine::platform_fs::is_windows_reserved_name(&seg.to_string_lossy()))
    }) {
        return Err(AppError::InvalidInput(format!(
            "Windows reserved device names are not allowed in path '{}'",
            trimmed
        )));
    }

    let canonical = if must_exist || path.exists() {
        fs::canonicalize(path).map_err(|e| AppError::NotFound(format!("{}: {}", trimmed, e)))?
    } else {
        let abs_candidate = if path.is_absolute() {
            path.to_path_buf()
        } else {
            std::env::current_dir()?.join(path)
        };
        let file_name = abs_candidate
            .file_name()
            .ok_or_else(|| AppError::InvalidInput("Missing file name".into()))?;
        let mut suffix_parts: Vec<std::ffi::OsString> = vec![file_name.to_os_string()];
        let mut cursor = abs_candidate.parent();
        let mut canonical_ancestor = None;

        while let Some(dir) = cursor {
            if dir.exists() {
                let canon_anc = fs::canonicalize(dir)?;
                if is_forbidden_system_path(&canon_anc) {
                    return Err(AppError::PolicyBlocked(format!(
                        "Access to protected system path '{}' is denied",
                        canon_anc.display()
                    )));
                }
                canonical_ancestor = Some(canon_anc);
                break;
            }
            if let Some(name) = dir.file_name() {
                suffix_parts.push(name.to_os_string());
            }
            cursor = dir.parent();
        }

        let mut rebuilt = canonical_ancestor.ok_or_else(|| {
            AppError::InvalidInput(format!(
                "Path '{}' has no existing ancestor directory",
                trimmed
            ))
        })?;
        for part in suffix_parts.iter().rev() {
            rebuilt.push(part);
        }
        rebuilt
    };

    if is_forbidden_system_path(&canonical) {
        return Err(AppError::PolicyBlocked(format!(
            "Access to protected system path '{}' is denied",
            canonical.display()
        )));
    }

    Ok(canonical)
}

/// Canonicalizes `sketch_dir` and ensures `requested_path` resolves strictly inside it.
/// Rejects `..` traversal, empty paths, null bytes, `.git` escapes, and symlinks leaving `sketch_dir`.
pub fn resolve_sandboxed_path(
    sketch_dir: &Path,
    requested_path: &str,
    must_exist: bool,
) -> Result<(PathBuf, PathBuf, String), String> {
    let trimmed = requested_path.trim();
    if trimmed.is_empty() {
        return Err("Path cannot be empty.".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Path cannot contain null bytes.".to_string());
    }

    let canonical_root = fs::canonicalize(sketch_dir)
        .map_err(|e| format!("Invalid active sketch directory: {}", e))?;
    if !canonical_root.is_dir() {
        return Err("Active sketch directory is not a directory.".to_string());
    }

    let raw = Path::new(trimmed);
    if raw.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!(
            "Path traversal ('..') is forbidden outside the sketch workspace: {}",
            trimmed
        ));
    }

    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        canonical_root.join(raw)
    };

    let resolved = if must_exist || candidate.exists() {
        let canon = fs::canonicalize(&candidate)
            .map_err(|e| format!("Path not found '{}': {}", trimmed, e))?;
        if !canon.starts_with(&canonical_root) {
            return Err(format!(
                "Access denied: '{}' resolves outside the active sketch directory.",
                trimmed
            ));
        }
        canon
    } else {
        let mut existing_ancestor = candidate.parent();
        let mut suffix_parts: Vec<std::ffi::OsString> = Vec::new();
        if let Some(name) = candidate.file_name() {
            suffix_parts.push(name.to_os_string());
        } else {
            return Err("Invalid file path: missing file name.".to_string());
        }

        while let Some(dir) = existing_ancestor {
            if dir.exists() {
                let canon_anc = fs::canonicalize(dir)
                    .map_err(|e| format!("Failed to resolve parent directory: {}", e))?;
                if !canon_anc.starts_with(&canonical_root) {
                    return Err(format!(
                        "Access denied: '{}' escapes the active sketch directory.",
                        trimmed
                    ));
                }
                let mut rebuilt = canon_anc;
                for part in suffix_parts.iter().rev() {
                    rebuilt.push(part);
                }
                return compute_rel_and_return(canonical_root, rebuilt);
            }
            if let Some(name) = dir.file_name() {
                suffix_parts.push(name.to_os_string());
            }
            existing_ancestor = dir.parent();
        }
        return Err(format!(
            "Access denied: '{}' has no valid ancestor in the sketch directory.",
            trimmed
        ));
    };

    compute_rel_and_return(canonical_root, resolved)
}

fn compute_rel_and_return(
    canonical_root: PathBuf,
    resolved: PathBuf,
) -> Result<(PathBuf, PathBuf, String), String> {
    let rel = resolved
        .strip_prefix(&canonical_root)
        .map_err(|_| "Access denied: path escapes active sketch directory.".to_string())?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if rel_str == ".git" || rel_str.starts_with(".git/") {
        return Err("Access denied: .git directory is protected.".to_string());
    }
    Ok((canonical_root, resolved, rel_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_temp_sketch_dir(prefix: &str) -> PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("flashcode_paths_{}_{}", prefix, unique));
        fs::create_dir_all(&dir).expect("create temp sketch dir");
        dir
    }

    #[test]
    fn path_sandboxing_rejects_traversal_and_external_paths() {
        let root = create_temp_sketch_dir("sandbox");
        fs::write(root.join("sketch.ino"), "void setup() {}\nvoid loop() {}\n").unwrap();

        let ok = resolve_sandboxed_path(&root, "sketch.ino", true);
        assert!(ok.is_ok());
        assert_eq!(ok.unwrap().2, "sketch.ino");

        let traversal = resolve_sandboxed_path(&root, "../../etc/passwd", true);
        assert!(traversal.is_err());

        let write_traversal = resolve_sandboxed_path(&root, "../escape.ino", false);
        assert!(write_traversal.is_err());

        let abs_outside = resolve_sandboxed_path(&root, "/etc/passwd", true);
        assert!(abs_outside.is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn path_sandboxing_rejects_symlinks_escaping_root() {
        use std::os::unix::fs::symlink;

        let root = create_temp_sketch_dir("symlink_sandbox");
        let outside = create_temp_sketch_dir("symlink_outside");
        let secret = outside.join("secret.txt");
        fs::write(&secret, "TOP_SECRET").unwrap();

        let link_path = root.join("escape_link.txt");
        symlink(&secret, &link_path).unwrap();

        let res = resolve_sandboxed_path(&root, "escape_link.txt", true);
        assert!(
            res.is_err(),
            "symlink escaping sketch root must be rejected"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn validate_safe_user_path_rejects_sensitive_dirs_without_creating_them() {
        let home = resolve_home_dir();
        if !home.is_empty() {
            let unique = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let ssh_new = Path::new(&home)
                .join(".ssh")
                .join(format!("flashcode_nonexistent_{}", unique));
            let ssh_target = ssh_new.join("test.txt");
            let res = validate_safe_user_path(&ssh_target.to_string_lossy(), false);
            assert!(matches!(res, Err(AppError::PolicyBlocked(_))));
            assert!(
                !ssh_new.exists(),
                "validate_safe_user_path must not create directories before policy check"
            );

            let config_target = Path::new(&home)
                .join(".config")
                .join("flashcode")
                .join("governance.json");
            let config_res = validate_safe_user_path(&config_target.to_string_lossy(), false);
            assert!(matches!(config_res, Err(AppError::PolicyBlocked(_))));
        }
    }
}
