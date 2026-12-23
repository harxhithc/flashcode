use super::repo::{validate_sketch_dir_async, GitRepo, LOCAL_GIT_TIMEOUT_SECS};
use crate::engine::platform::resolve_project_data_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_FS_CHECKPOINT_DEPTH: usize = 4;
const MAX_FS_CHECKPOINT_FILE_BYTES: u64 = 512 * 1024;
const FS_CHECKPOINT_SUBDIR: &str = "checkpoints";
const FS_CHECKPOINT_MANIFEST: &str = "manifest.json";

fn fs_checkpoints_dir(root: &Path) -> PathBuf {
    resolve_project_data_dir(FS_CHECKPOINT_SUBDIR, root)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FsCheckpointManifest {
    id: String,
    label: String,
    created_at_ms: u64,
    empty: bool,
    files: Vec<String>,
}

fn is_fs_checkpoint_file(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    if lower == "sketch.yaml" {
        return true;
    }
    Path::new(&lower)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| matches!(ext, "ino" | "cpp" | "cc" | "cxx" | "c" | "h" | "hh" | "hpp"))
}

fn is_safe_relative_path(rel_path: &str) -> bool {
    if rel_path.trim().is_empty() {
        return false;
    }
    let path = Path::new(rel_path);
    !path.is_absolute() && path.components().all(|c| matches!(c, Component::Normal(_)))
}

fn collect_fs_checkpoint_files(
    root: &Path,
    current: &Path,
    depth: usize,
    enforce_size_limit: bool,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > MAX_FS_CHECKPOINT_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if path.is_symlink()
                || matches!(
                    file_name.as_str(),
                    ".git" | ".flashcode" | "build" | "node_modules"
                )
            {
                continue;
            }
            collect_fs_checkpoint_files(root, &path, depth + 1, enforce_size_limit, out);
        } else if path.is_file() {
            if enforce_size_limit {
                let Ok(meta) = fs::metadata(&path) else {
                    continue;
                };
                if meta.len() > MAX_FS_CHECKPOINT_FILE_BYTES {
                    continue;
                }
            }
            if let Ok(canon) = fs::canonicalize(&path) {
                if !canon.starts_with(root) {
                    continue;
                }
                if let Ok(rel) = canon.strip_prefix(root) {
                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                    if is_fs_checkpoint_file(&rel_str) {
                        out.push((canon, rel_str));
                    }
                }
            }
        }
    }
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or_else(|| {
        format!(
            "Cannot determine parent directory for '{}'.",
            target.display()
        )
    })?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory '{}': {}", parent.display(), e))?;

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp_path = parent.join(format!(
        ".flashcode_cp_{}_{}.tmp",
        std::process::id(),
        unique
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to write checkpoint temp file '{}': {}",
            tmp_path.display(),
            e
        ));
    }
    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to restore file '{}': {}",
            target.display(),
            e
        ));
    }
    Ok(())
}

fn create_fs_checkpoint_sync(root: &Path, label: &str) -> Result<String, String> {
    let checkpoints_dir = fs_checkpoints_dir(root);
    fs::create_dir_all(&checkpoints_dir)
        .map_err(|e| format!("Failed to create checkpoint directory: {}", e))?;

    let mut millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let (checkpoint_id, snapshot_dir) = loop {
        let id = format!("fs_{}", millis);
        let candidate = checkpoints_dir.join(&id);
        if !candidate.exists() {
            break (id, candidate);
        }
        millis = millis.saturating_add(1);
    };
    fs::create_dir_all(&snapshot_dir)
        .map_err(|e| format!("Failed to create snapshot directory: {}", e))?;

    let mut files = Vec::new();
    collect_fs_checkpoint_files(root, root, 0, true, &mut files);
    files.sort_by(|a, b| a.1.cmp(&b.1));

    let mut backed_up_paths = Vec::with_capacity(files.len());
    for (abs_path, rel_path) in files {
        let dest = snapshot_dir.join(&rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Failed to create snapshot subdirectory for '{}': {}",
                    rel_path, e
                )
            })?;
        }
        fs::copy(&abs_path, &dest)
            .map_err(|e| format!("Failed to copy '{}' into snapshot: {}", rel_path, e))?;
        backed_up_paths.push(rel_path);
    }

    let manifest = FsCheckpointManifest {
        id: checkpoint_id.clone(),
        label: label.trim().to_string(),
        created_at_ms: millis,
        empty: backed_up_paths.is_empty(),
        files: backed_up_paths,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize snapshot manifest: {}", e))?;
    atomic_write_bytes(&snapshot_dir.join(FS_CHECKPOINT_MANIFEST), &manifest_bytes)?;

    Ok(checkpoint_id)
}

fn restore_fs_checkpoint_sync(root: &Path, checkpoint_id: &str) -> Result<(), String> {
    let snapshot_dir = fs_checkpoints_dir(root).join(checkpoint_id);
    if !snapshot_dir.is_dir() {
        return Err(format!("Checkpoint '{}' not found.", checkpoint_id));
    }

    let manifest_path = snapshot_dir.join(FS_CHECKPOINT_MANIFEST);
    let manifest_raw = fs::read_to_string(&manifest_path).map_err(|e| {
        format!(
            "Failed to read checkpoint manifest '{}': {}",
            checkpoint_id, e
        )
    })?;
    let manifest: FsCheckpointManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid checkpoint manifest '{}': {}", checkpoint_id, e))?;

    for rel in &manifest.files {
        if !is_safe_relative_path(rel) || !is_fs_checkpoint_file(rel) {
            return Err(format!(
                "Invalid relative path '{}' in checkpoint manifest.",
                rel
            ));
        }
    }

    let snapshot_set: HashSet<&str> = manifest.files.iter().map(String::as_str).collect();
    let mut current_files = Vec::new();
    collect_fs_checkpoint_files(root, root, 0, false, &mut current_files);

    for (abs_path, rel_path) in current_files {
        if !snapshot_set.contains(rel_path.as_str()) {
            fs::remove_file(&abs_path).map_err(|e| {
                format!(
                    "Failed to remove post-checkpoint file '{}': {}",
                    rel_path, e
                )
            })?;
            let mut parent = abs_path.parent();
            while let Some(dir) = parent {
                if dir == root {
                    break;
                }
                if fs::remove_dir(dir).is_err() {
                    break;
                }
                parent = dir.parent();
            }
        }
    }

    for rel in &manifest.files {
        let src = snapshot_dir.join(rel);
        let bytes = fs::read(&src).map_err(|e| {
            format!(
                "Failed to read snapshotted file '{}' from '{}': {}",
                rel, checkpoint_id, e
            )
        })?;
        let dest = root.join(rel);
        atomic_write_bytes(&dest, &bytes)?;
    }

    Ok(())
}

/// Creates a non-destructive snapshot commit stored under `refs/flashcode/checkpoints/<id>`
/// for Git repositories, or a filesystem snapshot under `<sketch_dir>/.flashcode/checkpoints/fs_<millis>/`
/// for non-Git sketch directories.
pub async fn git_create_checkpoint(
    sketch_dir: &str,
    label: String,
) -> Result<Option<String>, String> {
    let Some(repo) = GitRepo::open_optional(sketch_dir).await? else {
        let root = validate_sketch_dir_async(sketch_dir).await?;
        let checkpoint_id =
            tokio::task::spawn_blocking(move || create_fs_checkpoint_sync(&root, &label))
                .await
                .map_err(|e| format!("Snapshot task failed: {}", e))??;
        return Ok(Some(checkpoint_id));
    };

    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let temp_index = std::env::temp_dir().join(format!(
        "flashcode_git_idx_{}_{}",
        std::process::id(),
        unique
    ));

    let real_index = repo.root.join(".git").join("index");
    if tokio::fs::metadata(&real_index)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        tokio::fs::copy(&real_index, &temp_index)
            .await
            .map_err(|e| format!("Failed to copy git index for checkpoint: {}", e))?;
    }

    let temp_index_str = temp_index.to_string_lossy().to_string();
    // Never snapshot internal FlashCode artifacts (traces, checkpoints, caches)
    // into checkpoint commits, even if they exist in legacy sketch folders.
    let add_res = repo
        .run(
            &[
                "add",
                "-A",
                "--",
                ".",
                ":(exclude,glob)**/.flashcode/**",
                ":(exclude,glob)**/.flashcode",
            ],
            LOCAL_GIT_TIMEOUT_SECS,
            Some(("GIT_INDEX_FILE", &temp_index_str)),
        )
        .await;

    let tree_res = if matches!(add_res, Ok((true, _, _))) {
        repo.run(
            &["write-tree"],
            LOCAL_GIT_TIMEOUT_SECS,
            Some(("GIT_INDEX_FILE", &temp_index_str)),
        )
        .await
    } else {
        let _ = tokio::fs::remove_file(&temp_index).await;
        return Err(format!(
            "Failed to snapshot workspace into checkpoint: {}",
            add_res.map(|(_, _, e)| e).unwrap_or_else(|e| e).trim()
        ));
    };

    let _ = tokio::fs::remove_file(&temp_index).await;

    let (tree_ok, tree_out, tree_err) = tree_res?;
    if !tree_ok {
        return Err(format!("git write-tree failed: {}", tree_err.trim()));
    }
    let tree_hash = tree_out.trim();

    let (head_ok, head_out, _) = repo
        .run(
            &["rev-parse", "--verify", "HEAD"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;

    let msg = format!("flashcode-checkpoint: {}", label.trim());
    let commit_args: Vec<&str> = if head_ok && !head_out.trim().is_empty() {
        vec!["commit-tree", tree_hash, "-p", head_out.trim(), "-m", &msg]
    } else {
        vec!["commit-tree", tree_hash, "-m", &msg]
    };

    let (c_ok, c_out, c_err) = repo.run(&commit_args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !c_ok {
        return Err(format!("git commit-tree failed: {}", c_err.trim()));
    }
    let commit_hash = c_out.trim().to_string();
    let checkpoint_id = format!("cp_{}", unique);
    let ref_name = format!("refs/flashcode/checkpoints/{}", checkpoint_id);

    let (r_ok, _, r_err) = repo
        .run(
            &["update-ref", &ref_name, &commit_hash],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !r_ok {
        return Err(format!("git update-ref failed: {}", r_err.trim()));
    }

    Ok(Some(checkpoint_id))
}

/// Restores the working tree cleanly to a previously created `refs/flashcode/checkpoints/<id>`
/// Git snapshot or the app-managed filesystem snapshot for the project.
pub async fn git_restore_checkpoint(sketch_dir: &str, checkpoint_id: String) -> Result<(), String> {
    let trimmed = checkpoint_id.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Invalid checkpoint ID.".to_string());
    }

    if trimmed.starts_with("fs_") {
        let root = validate_sketch_dir_async(sketch_dir).await?;
        let id = trimmed.to_string();
        return tokio::task::spawn_blocking(move || restore_fs_checkpoint_sync(&root, &id))
            .await
            .map_err(|e| format!("Snapshot restore task failed: {}", e))?;
    }

    let repo = GitRepo::open(sketch_dir).await?;
    let ref_name = format!("refs/flashcode/checkpoints/{}", trimmed);

    let (verify_ok, _, _) = repo
        .run(
            &["rev-parse", "--verify", &ref_name],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !verify_ok {
        return Err(format!("Checkpoint '{}' not found.", trimmed));
    }

    let (rt_ok, _, rt_err) = repo
        .run(
            &["read-tree", "--reset", "-u", &ref_name],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !rt_ok {
        return Err(format!(
            "Failed to restore checkpoint tree: {}",
            rt_err.trim()
        ));
    }

    let _ = repo
        .run(&["clean", "-fd"], LOCAL_GIT_TIMEOUT_SECS, None)
        .await;

    let (head_ok, _, _) = repo
        .run(
            &["rev-parse", "--verify", "HEAD"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if head_ok {
        let _ = repo
            .run(
                &["reset", "--mixed", "-q", "HEAD"],
                LOCAL_GIT_TIMEOUT_SECS,
                None,
            )
            .await;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_non_git_dir(label: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "flashcode_fs_checkpoint_{}_{}_{}",
            label,
            std::process::id(),
            unique
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cleanup_non_git_dir(dir: &Path) {
        crate::engine::platform::cleanup_sketch_storage_dir(dir);
    }

    #[tokio::test]
    async fn non_git_fs_checkpoint_creates_and_restores_modified_and_added_files() {
        let dir = temp_non_git_dir("roundtrip");
        let dir_str = dir.to_string_lossy().to_string();

        fs::write(dir.join("main.ino"), "void setup() {}\nvoid loop() {}\n").unwrap();
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src").join("sensor.hpp"),
            "#pragma once\n#define PIN 4\n",
        )
        .unwrap();
        fs::write(dir.join("sketch.yaml"), "default_fqbn: esp32:esp32:esp32\n").unwrap();
        fs::create_dir_all(dir.join("build")).unwrap();
        fs::write(dir.join("build").join("artifact.ino"), "// build output\n").unwrap();

        let cp = git_create_checkpoint(&dir_str, "before-agent".to_string())
            .await
            .expect("create checkpoint")
            .expect("expected fs checkpoint id");
        assert!(cp.starts_with("fs_"));

        let manifest_path = fs_checkpoints_dir(&dir).join(&cp).join("manifest.json");
        assert!(manifest_path.is_file());
        assert!(!dir.join(".flashcode").exists());
        let manifest: FsCheckpointManifest =
            serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
        assert!(!manifest.empty);
        assert_eq!(
            manifest.files,
            vec![
                "main.ino".to_string(),
                "sketch.yaml".to_string(),
                "src/sensor.hpp".to_string(),
            ]
        );

        // Mutate existing file, delete subdirectory file, and add extra .h files.
        fs::write(dir.join("main.ino"), "// corrupted by agent\n").unwrap();
        fs::remove_file(dir.join("src").join("sensor.hpp")).unwrap();
        fs::write(dir.join("extra_helper.h"), "#error should be deleted\n").unwrap();
        fs::create_dir_all(dir.join("added_dir")).unwrap();
        fs::write(dir.join("added_dir").join("temp.cpp"), "int x = 1;\n").unwrap();
        // Unrelated non-source file should not be deleted.
        fs::write(dir.join("notes.txt"), "keep me\n").unwrap();

        git_restore_checkpoint(&dir_str, cp)
            .await
            .expect("restore checkpoint");

        assert_eq!(
            fs::read_to_string(dir.join("main.ino")).unwrap(),
            "void setup() {}\nvoid loop() {}\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("src").join("sensor.hpp")).unwrap(),
            "#pragma once\n#define PIN 4\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("sketch.yaml")).unwrap(),
            "default_fqbn: esp32:esp32:esp32\n"
        );
        assert!(!dir.join("extra_helper.h").exists());
        assert!(!dir.join("added_dir").join("temp.cpp").exists());
        assert_eq!(
            fs::read_to_string(dir.join("notes.txt")).unwrap(),
            "keep me\n"
        );
        assert!(dir.join("build").join("artifact.ino").exists());

        cleanup_non_git_dir(&dir);
    }

    #[tokio::test]
    async fn non_git_fs_checkpoint_handles_empty_workspace_and_rejects_traversal() {
        let dir = temp_non_git_dir("empty_and_invalid");
        let dir_str = dir.to_string_lossy().to_string();

        let cp = git_create_checkpoint(&dir_str, "empty".to_string())
            .await
            .unwrap()
            .unwrap();
        let manifest_path = fs_checkpoints_dir(&dir).join(&cp).join("manifest.json");
        let manifest: FsCheckpointManifest =
            serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
        assert!(manifest.empty);
        assert!(manifest.files.is_empty());

        fs::write(dir.join("new_file.ino"), "void setup() {}\n").unwrap();
        git_restore_checkpoint(&dir_str, cp).await.unwrap();
        assert!(!dir.join("new_file.ino").exists());

        assert!(git_restore_checkpoint(&dir_str, "../fs_123".to_string())
            .await
            .is_err());
        assert!(
            git_restore_checkpoint(&dir_str, "fs_nonexistent".to_string())
                .await
                .is_err()
        );

        cleanup_non_git_dir(&dir);
    }
}
