use super::repo::{is_git_available, GitRepo, LOCAL_GIT_TIMEOUT_SECS};
use super::{
    GitBranchInfo, GitCommitGraphEntry, GitDiffHunk, GitFileDiff, GitFileEntry, GitStatusSummary,
};
use crate::engine::paths::resolve_sandboxed_path;

pub fn parse_porcelain_v2_status(stdout: &str) -> GitStatusSummary {
    let mut branch = "main".to_string();
    let mut has_upstream = false;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut staged = Vec::new();
    let mut modified = Vec::new();
    let mut untracked = Vec::new();

    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            let trimmed = rest.trim();
            if trimmed != "(detached)" && trimmed != "(initial)" && !trimmed.is_empty() {
                branch = trimmed.to_string();
            } else if trimmed == "(detached)" {
                branch = "HEAD (detached)".to_string();
            }
        } else if line.starts_with("# branch.upstream ") {
            has_upstream = true;
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(a) = part.strip_prefix('+') {
                    ahead = a.parse::<u32>().unwrap_or(0);
                } else if let Some(b) = part.strip_prefix('-') {
                    behind = b.parse::<u32>().unwrap_or(0);
                }
            }
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let parts: Vec<&str> = line.splitn(9, ' ').collect();
            if parts.len() >= 9 {
                let xy = parts[1].as_bytes();
                let path = parts[8].split('\t').next().unwrap_or(parts[8]).to_string();
                if xy.len() == 2 {
                    let x = xy[0] as char;
                    let y = xy[1] as char;
                    if x != '.' {
                        staged.push(GitFileEntry {
                            path: path.clone(),
                            status: x.to_string(),
                        });
                    }
                    if y != '.' {
                        modified.push(GitFileEntry {
                            path,
                            status: y.to_string(),
                        });
                    }
                }
            }
        } else if let Some(rest) = line.strip_prefix("? ") {
            let path = rest.trim().to_string();
            if !path.is_empty() {
                untracked.push(GitFileEntry {
                    path,
                    status: "?".to_string(),
                });
            }
        }
    }

    let total_changed = staged.len() + modified.len() + untracked.len();
    GitStatusSummary {
        git_available: true,
        is_repo: true,
        branch,
        has_upstream,
        has_remote: has_upstream,
        remote_url: None,
        ahead,
        behind,
        staged,
        modified,
        untracked,
        total_changed,
    }
}

impl GitStatusSummary {
    fn empty(git_available: bool) -> Self {
        Self {
            git_available,
            is_repo: false,
            branch: String::new(),
            has_upstream: false,
            has_remote: false,
            remote_url: None,
            ahead: 0,
            behind: 0,
            staged: Vec::new(),
            modified: Vec::new(),
            untracked: Vec::new(),
            total_changed: 0,
        }
    }
}

pub async fn git_status(sketch_dir: &str) -> Result<GitStatusSummary, String> {
    if !is_git_available().await {
        return Ok(GitStatusSummary::empty(false));
    }
    let Some(repo) = GitRepo::open_optional(sketch_dir).await? else {
        return Ok(GitStatusSummary::empty(true));
    };

    let (ok, stdout, stderr) = repo
        .run(
            &["status", "--porcelain=v2", "--branch"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !ok {
        return Err(format!("git status failed: {}", stderr.trim()));
    }
    let mut summary = parse_porcelain_v2_status(&stdout);
    let (r_ok, r_out, _) = repo
        .run(
            &["remote", "get-url", "origin"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if r_ok && !r_out.trim().is_empty() {
        summary.has_remote = true;
        summary.remote_url = Some(r_out.trim().to_string());
    } else {
        let (all_ok, all_out, _) = repo.run(&["remote"], LOCAL_GIT_TIMEOUT_SECS, None).await?;
        if all_ok && !all_out.trim().is_empty() {
            summary.has_remote = true;
        }
    }
    Ok(summary)
}

async fn resolve_sandboxed_batch(
    root: std::path::PathBuf,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let mut rel_paths = Vec::with_capacity(paths.len());
        for p in &paths {
            let (_, _, rel) = resolve_sandboxed_path(&root, p, false)?;
            rel_paths.push(rel);
        }
        Ok(rel_paths)
    })
    .await
    .map_err(|e| format!("Failed to resolve paths: {}", e))?
}

pub async fn git_stage_files(sketch_dir: &str, paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let repo = GitRepo::open(sketch_dir).await?;
    let rel_paths = resolve_sandboxed_batch(repo.root.clone(), paths).await?;
    let mut args: Vec<&str> = vec!["add", "--"];
    for r in &rel_paths {
        args.push(r.as_str());
    }
    let (ok, _, stderr) = repo.run(&args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("git add failed: {}", stderr.trim()));
    }
    Ok(())
}

pub async fn git_unstage_files(sketch_dir: &str, paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let repo = GitRepo::open(sketch_dir).await?;
    let rel_paths = resolve_sandboxed_batch(repo.root.clone(), paths).await?;
    let mut args: Vec<&str> = vec!["restore", "--staged", "--"];
    for r in &rel_paths {
        args.push(r.as_str());
    }
    let (ok, _, stderr) = repo.run(&args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        let mut rm_args: Vec<&str> = vec!["rm", "--cached", "-q", "--"];
        for r in &rel_paths {
            rm_args.push(r.as_str());
        }
        let (rm_ok, _, rm_err) = repo.run(&rm_args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
        if !rm_ok {
            return Err(format!(
                "git unstage failed: {} ({})",
                stderr.trim(),
                rm_err.trim()
            ));
        }
    }
    Ok(())
}

pub async fn git_discard_file(sketch_dir: &str, path: String) -> Result<(), String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let root_clone = repo.root.clone();
    let (_, abs_target, rel) =
        tokio::task::spawn_blocking(move || resolve_sandboxed_path(&root_clone, &path, false))
            .await
            .map_err(|e| format!("Failed to resolve path: {}", e))??;

    let (tracked, _, _) = repo
        .run(
            &["ls-files", "--error-unmatch", "--", &rel],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;

    if tracked {
        let (ok, _, stderr) = repo
            .run(&["checkout", "--", &rel], LOCAL_GIT_TIMEOUT_SECS, None)
            .await?;
        if !ok {
            return Err(format!("Failed to discard '{}': {}", rel, stderr.trim()));
        }
    } else if tokio::fs::metadata(&abs_target)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        tokio::fs::remove_file(&abs_target)
            .await
            .map_err(|e| format!("Failed to remove untracked '{}': {}", rel, e))?;
    }
    Ok(())
}

fn parse_hunk_range(token: &str) -> (usize, usize) {
    let clean = token.trim_start_matches(['+', '-']);
    if let Some((start_s, count_s)) = clean.split_once(',') {
        let start = start_s.parse::<usize>().unwrap_or(1);
        let count = count_s.parse::<usize>().unwrap_or(1);
        (start, count)
    } else {
        let start = clean.parse::<usize>().unwrap_or(1);
        (start, 1)
    }
}

pub fn parse_unified_diff_hunks(diff_stdout: &str) -> Vec<GitDiffHunk> {
    let mut hunks = Vec::new();
    for line in diff_stdout.lines() {
        if !line.starts_with("@@ ") {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        let (_, old_count) = parse_hunk_range(parts[1]);
        let (new_start, new_count) = parse_hunk_range(parts[2]);

        if new_count == 0 {
            hunks.push(GitDiffHunk {
                kind: "deleted".to_string(),
                start_line: new_start.max(1),
                end_line: new_start.max(1),
            });
        } else if old_count == 0 {
            hunks.push(GitDiffHunk {
                kind: "added".to_string(),
                start_line: new_start.max(1),
                end_line: (new_start + new_count - 1).max(1),
            });
        } else {
            hunks.push(GitDiffHunk {
                kind: "modified".to_string(),
                start_line: new_start.max(1),
                end_line: (new_start + new_count - 1).max(1),
            });
        }
    }
    hunks
}

pub async fn git_file_diff(
    sketch_dir: &str,
    file_path: String,
    staged: bool,
) -> Result<GitFileDiff, String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let root_clone = repo.root.clone();
    let (_, abs_target, rel) =
        tokio::task::spawn_blocking(move || resolve_sandboxed_path(&root_clone, &file_path, false))
            .await
            .map_err(|e| format!("Failed to resolve path: {}", e))??;

    let spec = format!("HEAD:{}", rel);
    let index_spec = format!(":{}", rel);
    let orig_args = ["show", spec.as_str()];
    let index_args = ["show", index_spec.as_str()];
    let diff_args: Vec<&str> = if staged {
        vec!["diff", "--cached", "--unified=0", "--", &rel]
    } else {
        vec!["diff", "HEAD", "--unified=0", "--", &rel]
    };

    let orig_fut = repo.run(&orig_args, LOCAL_GIT_TIMEOUT_SECS, None);
    let curr_fut = async {
        if staged {
            let (idx_ok, idx_out, _) = repo.run(&index_args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
            Ok::<String, String>(if idx_ok { idx_out } else { String::new() })
        } else if tokio::fs::metadata(&abs_target)
            .await
            .map(|m| m.is_file())
            .unwrap_or(false)
        {
            match tokio::fs::read_to_string(&abs_target).await {
                Ok(s) => Ok(s),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
                Err(e) => Err(format!("Failed to read '{}': {}", abs_target.display(), e)),
            }
        } else {
            Ok(String::new())
        }
    };
    let diff_fut = repo.run(&diff_args, LOCAL_GIT_TIMEOUT_SECS, None);

    let (orig_res, curr_res, diff_res) = tokio::join!(orig_fut, curr_fut, diff_fut);
    let (orig_ok, orig_out, _) = orig_res?;
    let original_content = if orig_ok { orig_out } else { String::new() };
    let current_content = curr_res?;
    let (diff_ok, diff_out, _) = diff_res?;

    let raw_diff = if diff_ok && !diff_out.trim().is_empty() {
        diff_out
    } else if original_content.is_empty() && !current_content.is_empty() {
        let line_count = current_content.lines().count().max(1);
        format!("@@ -0,0 +1,{} @@\n", line_count)
    } else {
        String::new()
    };

    let hunks = parse_unified_diff_hunks(&raw_diff);

    Ok(GitFileDiff {
        file_path: rel,
        staged,
        original_content,
        current_content,
        hunks,
        raw_diff,
    })
}

pub async fn git_staged_diff_text(sketch_dir: &str) -> Result<String, String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let (ok, stdout, stderr) = repo
        .run(
            &["diff", "--cached", "--no-color"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !ok {
        return Err(format!("git diff --cached failed: {}", stderr.trim()));
    }
    Ok(stdout)
}

pub async fn git_commit(sketch_dir: &str, message: String) -> Result<String, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("Commit message cannot be empty.".to_string());
    }
    let repo = GitRepo::open(sketch_dir).await?;
    let (ok, stdout, stderr) = repo
        .run(&["commit", "-m", trimmed], LOCAL_GIT_TIMEOUT_SECS, None)
        .await?;
    if !ok {
        return Err(format!(
            "git commit failed: {}",
            if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            }
        ));
    }
    Ok(stdout.trim().to_string())
}

pub async fn git_list_branches(sketch_dir: &str) -> Result<Vec<GitBranchInfo>, String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let (ok, stdout, stderr) = repo
        .run(
            &["branch", "--format=%(HEAD)|%(refname:short)"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !ok {
        return Err(format!("git branch failed: {}", stderr.trim()));
    }
    let mut branches = Vec::new();
    for line in stdout.lines() {
        if let Some((head, name)) = line.split_once('|') {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                branches.push(GitBranchInfo {
                    name: trimmed.to_string(),
                    is_current: head.trim() == "*",
                });
            }
        }
    }
    Ok(branches)
}

pub async fn git_checkout_branch(
    sketch_dir: &str,
    branch: String,
    create: bool,
) -> Result<(), String> {
    let trimmed = branch.trim();
    if trimmed.is_empty() {
        return Err("Branch name cannot be empty.".to_string());
    }
    let repo = GitRepo::open(sketch_dir).await?;
    let args: Vec<&str> = if create {
        vec!["checkout", "-b", trimmed]
    } else {
        vec!["checkout", trimmed]
    };
    let (ok, _, stderr) = repo.run(&args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("git checkout failed: {}", stderr.trim()));
    }
    Ok(())
}

pub fn parse_git_log_graph(stdout: &str) -> Vec<GitCommitGraphEntry> {
    let mut entries = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.splitn(5, '\x1f').collect();
        if parts.len() < 5 {
            continue;
        }
        let hash = parts[0].trim().to_string();
        let raw_refs = parts[1].trim();
        let author = parts[2].trim().to_string();
        let relative_time = parts[3].trim().to_string();
        let message = parts[4].trim().to_string();

        let refs = if raw_refs.is_empty() {
            Vec::new()
        } else {
            raw_refs
                .split(',')
                .map(|r| r.trim().trim_start_matches("HEAD -> ").trim().to_string())
                .filter(|r| !r.is_empty() && r != "HEAD")
                .collect()
        };

        if !hash.is_empty() {
            entries.push(GitCommitGraphEntry {
                hash,
                message,
                author,
                relative_time,
                refs,
            });
        }
    }
    entries
}

pub async fn git_commit_graph(
    sketch_dir: &str,
    limit: usize,
) -> Result<Vec<GitCommitGraphEntry>, String> {
    let Some(repo) = GitRepo::open_optional(sketch_dir).await? else {
        return Ok(Vec::new());
    };
    let count = limit.clamp(1, 50).to_string();
    let (ok, stdout, _) = repo
        .run(
            &["log", "-n", &count, "--format=%h\x1f%D\x1f%an\x1f%ar\x1f%s"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !ok {
        return Ok(Vec::new());
    }
    Ok(parse_git_log_graph(&stdout))
}
