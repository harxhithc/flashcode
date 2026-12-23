pub mod checkpoint;
pub mod repo;
pub mod status_diff;
pub mod sync;
pub mod watcher;

use serde::{Deserialize, Serialize};

pub const EMBEDDED_GITIGNORE_TEMPLATE: &str = "\
build/
.flashcode/
*.elf
*.bin
*.hex
*.map
*.o
*.d
compile_commands.json
";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoInfo {
    pub git_available: bool,
    pub is_repo: bool,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub has_gitignore: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileEntry {
    pub path: String,
    pub status: String, // "M" | "A" | "D" | "R" | "?"
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub git_available: bool,
    pub is_repo: bool,
    pub branch: String,
    pub has_upstream: bool,
    pub has_remote: bool,
    pub remote_url: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub staged: Vec<GitFileEntry>,
    pub modified: Vec<GitFileEntry>,
    pub untracked: Vec<GitFileEntry>,
    pub total_changed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffHunk {
    pub kind: String, // "added" | "modified" | "deleted"
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiff {
    pub file_path: String,
    pub staged: bool,
    pub original_content: String,
    pub current_content: String,
    pub hunks: Vec<GitDiffHunk>,
    pub raw_diff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitGraphEntry {
    pub hash: String,
    pub message: String,
    pub author: String,
    pub relative_time: String,
    pub refs: Vec<String>,
}

pub use checkpoint::{git_create_checkpoint, git_restore_checkpoint};
pub use repo::{
    ensure_embedded_gitignore, ensure_embedded_gitignore_at, git_init_repo, git_repo_info,
    is_git_available,
};
pub use status_diff::{
    git_checkout_branch, git_commit, git_commit_graph, git_discard_file, git_file_diff,
    git_list_branches, git_stage_files, git_staged_diff_text, git_status, git_unstage_files,
    parse_git_log_graph, parse_porcelain_v2_status, parse_unified_diff_hunks,
};
pub use sync::{
    git_add_remote, git_fetch, git_publish_branch, git_publish_to_github, git_pull, git_push,
    git_stash_pop, git_stash_push, git_sync,
};
pub use watcher::{
    GitWatchStatus, GitWatcherManager, GitWorkspaceChangedEvent, GIT_WORKSPACE_CHANGED_EVENT,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn create_temp_dir(prefix: &str) -> PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("flashcode_git_{}_{}", prefix, unique));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parses_porcelain_v2_status_and_ahead_behind() {
        let sample = "\
# branch.oid abc123
# branch.head feat/bme280
# branch.upstream origin/feat/bme280
# branch.ab +2 -1
1 M. N... 100644 100644 100644 aaa bbb src/main.ino
1 .M N... 100644 100644 100644 ccc ddd include/sensor.h
? notes.txt
";
        let summary = parse_porcelain_v2_status(sample);
        assert_eq!(summary.branch, "feat/bme280");
        assert!(summary.has_upstream);
        assert_eq!(summary.ahead, 2);
        assert_eq!(summary.behind, 1);
        assert_eq!(summary.staged.len(), 1);
        assert_eq!(summary.staged[0].path, "src/main.ino");
        assert_eq!(summary.modified.len(), 1);
        assert_eq!(summary.modified[0].path, "include/sensor.h");
        assert_eq!(summary.untracked.len(), 1);
        assert_eq!(summary.total_changed, 3);
    }

    #[test]
    fn parses_unified_diff_hunks_for_added_modified_deleted() {
        let diff = "\
@@ -0,0 +1,3 @@
@@ -5,2 +8,2 @@
@@ -12 +11,0 @@
";
        let hunks = parse_unified_diff_hunks(diff);
        assert_eq!(hunks.len(), 3);
        assert_eq!(
            hunks[0],
            GitDiffHunk {
                kind: "added".to_string(),
                start_line: 1,
                end_line: 3
            }
        );
        assert_eq!(
            hunks[1],
            GitDiffHunk {
                kind: "modified".to_string(),
                start_line: 8,
                end_line: 9
            }
        );
        assert_eq!(
            hunks[2],
            GitDiffHunk {
                kind: "deleted".to_string(),
                start_line: 11,
                end_line: 11
            }
        );
    }

    #[tokio::test]
    async fn git_init_creates_embedded_gitignore_and_checkpoints_restore_cleanly() {
        if !is_git_available().await {
            return;
        }
        let dir = create_temp_dir("checkpoint");
        let dir_str = dir.to_string_lossy().to_string();

        let info = git_init_repo(&dir_str).await.expect("git init");
        assert!(info.is_repo);
        assert!(info.has_gitignore);
        let gitignore = fs::read_to_string(dir.join(".gitignore")).unwrap();
        assert!(gitignore.contains("build/"));
        assert!(gitignore.contains("*.elf"));
        assert!(gitignore.contains("compile_commands.json"));

        let _ = repo::run_git_in(
            &dir,
            &["config", "user.email", "test@flashcode.local"],
            5,
            None,
        )
        .await;
        let _ = repo::run_git_in(&dir, &["config", "user.name", "FlashCode Test"], 5, None).await;
        let _ = repo::run_git_in(&dir, &["config", "core.autocrlf", "false"], 5, None).await;

        fs::write(dir.join("sketch.ino"), "void setup() {}\nvoid loop() {}\n").unwrap();
        git_stage_files(
            &dir_str,
            vec!["sketch.ino".to_string(), ".gitignore".to_string()],
        )
        .await
        .unwrap();
        git_commit(&dir_str, "chore: initial sketch".to_string())
            .await
            .unwrap();

        fs::write(
            dir.join("sketch.ino"),
            "// pre-agent\nvoid setup() {}\nvoid loop() {}\n",
        )
        .unwrap();

        let unstaged = git_file_diff(&dir_str, "sketch.ino".to_string(), false)
            .await
            .expect("unstaged diff");
        assert_eq!(
            unstaged.original_content,
            "void setup() {}\nvoid loop() {}\n"
        );
        assert_eq!(
            unstaged.current_content,
            "// pre-agent\nvoid setup() {}\nvoid loop() {}\n"
        );
        assert!(!unstaged.hunks.is_empty());
        let staged_empty = git_file_diff(&dir_str, "sketch.ino".to_string(), true)
            .await
            .expect("staged diff");
        assert_eq!(staged_empty.original_content, staged_empty.current_content);

        let cp = git_create_checkpoint(&dir_str, "before-agent".to_string())
            .await
            .unwrap()
            .expect("checkpoint id");

        fs::write(dir.join("sketch.ino"), "// broken agent code\n").unwrap();
        fs::write(dir.join("broken_helper.h"), "#error broken\n").unwrap();

        git_restore_checkpoint(&dir_str, cp).await.unwrap();

        assert_eq!(
            fs::read_to_string(dir.join("sketch.ino")).unwrap(),
            "// pre-agent\nvoid setup() {}\nvoid loop() {}\n"
        );
        assert!(!dir.join("broken_helper.h").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
