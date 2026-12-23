use super::super::repo::{run_git_in, LOCAL_GIT_TIMEOUT_SECS};
use super::filters::{is_ignored_watch_path, resolve_repo_root, should_watch_subdir};
use super::types::RepoFingerprint;
use super::MAX_DIR_DEPTH;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::time::UNIX_EPOCH;

pub(super) fn hash_dir_entries(root: &Path) -> u64 {
    let mut entries_list: Vec<(String, bool, u64, u128)> = Vec::new();
    collect_metadata_entries(root, root, 0, &mut entries_list);
    entries_list.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hasher = DefaultHasher::new();
    for item in entries_list {
        item.hash(&mut hasher);
    }
    hasher.finish()
}

fn collect_metadata_entries(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<(String, bool, u64, u128)>,
) {
    if depth > MAX_DIR_DEPTH {
        return;
    }
    let Ok(rd) = std::fs::read_dir(current) else {
        return;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let rel = path.strip_prefix(root).unwrap_or(&path);
        if is_ignored_watch_path(rel) {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let is_dir = ft.is_dir();
        let len = if is_dir { 0 } else { meta.len() };
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        out.push((
            rel.to_string_lossy().replace('\\', "/"),
            is_dir,
            len,
            modified_ns,
        ));
        if is_dir && should_watch_subdir(rel) {
            collect_metadata_entries(root, &path, depth + 1, out);
        }
    }
}

async fn hash_git_query(repo_root: &Path, args: &[&str], hasher: &mut DefaultHasher) {
    let (ok, stdout, _) = run_git_in(repo_root, args, LOCAL_GIT_TIMEOUT_SECS, None)
        .await
        .unwrap_or((false, String::new(), String::new()));
    ok.hash(hasher);
    stdout.hash(hasher);
}

pub(super) async fn compute_repo_fingerprint(sketch_dir: &Path) -> RepoFingerprint {
    let dir_exists = tokio::fs::try_exists(sketch_dir).await.unwrap_or(false);
    if !dir_exists {
        return RepoFingerprint::Missing;
    }

    let Some(repo_root) = resolve_repo_root(sketch_dir).await else {
        let owned = sketch_dir.to_path_buf();
        let sig = tokio::task::spawn_blocking(move || hash_dir_entries(&owned))
            .await
            .unwrap_or(0);
        return RepoFingerprint::NotRepo { dir_sig: sig };
    };

    let mut hasher = DefaultHasher::new();
    hash_git_query(
        &repo_root,
        &["status", "--porcelain=v2", "--branch"],
        &mut hasher,
    )
    .await;
    hash_git_query(
        &repo_root,
        &["for-each-ref", "--format=%(refname)=%(objectname)"],
        &mut hasher,
    )
    .await;
    hash_git_query(&repo_root, &["remote", "-v"], &mut hasher).await;

    let dir_for_meta = sketch_dir.to_path_buf();
    let meta_sig = tokio::task::spawn_blocking(move || hash_dir_entries(&dir_for_meta))
        .await
        .unwrap_or(0);
    meta_sig.hash(&mut hasher);

    RepoFingerprint::Repo {
        root: repo_root.to_string_lossy().to_string(),
        status_sig: hasher.finish(),
    }
}
