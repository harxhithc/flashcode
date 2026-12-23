use super::super::repo::{find_repo_root, is_git_available};
use std::path::{Component, Path, PathBuf};

pub fn normalize_window_label(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "main".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn is_virtual_sketch_dir(path: &str) -> bool {
    let norm = path.trim().replace('\\', "/");
    norm == "builtin" || norm.starts_with("builtin/")
}

pub(super) fn canonicalize_best_effort(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    if let Some(parent) = path.parent() {
        if let Ok(canon_parent) = std::fs::canonicalize(parent) {
            if let Some(name) = path.file_name() {
                return canon_parent.join(name);
            }
            return canon_parent;
        }
    }
    path.to_path_buf()
}

pub(super) async fn resolve_repo_root(dir: &Path) -> Option<PathBuf> {
    if !is_git_available().await {
        return None;
    }
    let root_path = find_repo_root(dir).await.ok()??;
    Some(std::fs::canonicalize(&root_path).unwrap_or(root_path))
}

fn normalize_watch_seg(raw: &str) -> std::borrow::Cow<'_, str> {
    if cfg!(any(windows, target_os = "macos")) {
        std::borrow::Cow::Owned(raw.to_ascii_lowercase())
    } else {
        std::borrow::Cow::Borrowed(raw)
    }
}

/// Returns `true` when a relative path inside the watched workspace should be ignored
/// to avoid noisy rebuilds, lock-file storms, or cache churn.
pub fn is_ignored_watch_path(rel_path: &Path) -> bool {
    let mut comps = rel_path.components().peekable();
    let Some(first) = comps.next() else {
        return false;
    };

    let first_raw = first.as_os_str().to_string_lossy();
    let first_str = normalize_watch_seg(&first_raw);
    if matches!(
        first_str.as_ref(),
        "build" | ".flashcode" | "node_modules" | "target" | ".cache"
    ) {
        return true;
    }

    if let Some(file_raw) = rel_path.file_name().and_then(|s| s.to_str()) {
        let file_name = normalize_watch_seg(file_raw);
        if file_name.ends_with(".lock")
            || file_name.ends_with(".tmp")
            || file_name.ends_with(".swp")
            || file_name.ends_with(".swo")
            || file_name.ends_with('~')
            || file_name.starts_with(".flashcode_cp_")
            || file_name.starts_with(".flashcode_tmp_")
            || matches!(
                file_name.as_ref(),
                ".ds_store" | ".DS_Store" | "thumbs.db" | "Thumbs.db"
            )
        {
            return true;
        }
    }

    if first_str == ".git" {
        if let Some(second) = comps.next() {
            let second_raw = second.as_os_str().to_string_lossy();
            let second_str = normalize_watch_seg(&second_raw);
            if matches!(
                second_str.as_ref(),
                "objects" | "hooks" | "info" | "rr-cache" | "lfs"
            ) {
                return true;
            }
            if second_str == "logs" {
                if let Some(third) = comps.next() {
                    let third_raw = third.as_os_str().to_string_lossy();
                    if normalize_watch_seg(&third_raw) == "refs" {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    for comp in rel_path.components() {
        if let Component::Normal(seg) = comp {
            let s_raw = seg.to_string_lossy();
            let s = normalize_watch_seg(&s_raw);
            if matches!(
                s.as_ref(),
                "build" | ".flashcode" | "node_modules" | "target"
            ) {
                return true;
            }
        }
    }

    false
}

/// Returns `true` when `dir_path` should be recursively descended/watched.
pub(super) fn should_watch_subdir(rel_path: &Path) -> bool {
    if rel_path.as_os_str().is_empty() {
        return true;
    }
    if is_ignored_watch_path(rel_path) {
        return false;
    }
    let mut comps = rel_path.components();
    if let Some(Component::Normal(first)) = comps.next() {
        if first.to_string_lossy() == ".git" {
            if let Some(Component::Normal(second)) = comps.next() {
                return matches!(
                    second.to_string_lossy().as_ref(),
                    "refs" | "heads" | "remotes" | "tags" | "logs"
                ) || rel_path.starts_with(Path::new(".git/refs"));
            }
            return true;
        }
    }
    true
}
