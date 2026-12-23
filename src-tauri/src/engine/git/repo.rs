use super::{GitRepoInfo, EMBEDDED_GITIGNORE_TEMPLATE};
use crate::engine::error::AppError;
use crate::engine::process::{run_captured, ProcessSpec};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const NETWORK_GIT_TIMEOUT_SECS: u64 = 30;
pub const LOCAL_GIT_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone)]
pub struct GitRepo {
    pub root: PathBuf,
}

pub(super) async fn find_repo_root(dir: &Path) -> Result<Option<PathBuf>, String> {
    let (ok, stdout, _) = run_git_in(
        dir,
        &["rev-parse", "--show-toplevel"],
        LOCAL_GIT_TIMEOUT_SECS,
        None,
    )
    .await?;
    let root_str = stdout.trim();
    if !ok || root_str.is_empty() {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(root_str)))
    }
}

impl GitRepo {
    /// Opens the Git repository containing `sketch_dir` with a single `git rev-parse --show-toplevel` call.
    pub async fn open(sketch_dir: &str) -> Result<Self, String> {
        let dir = validate_sketch_dir_async(sketch_dir).await?;
        let root = find_repo_root(&dir)
            .await?
            .ok_or_else(|| "Not a Git repository.".to_string())?;
        Ok(Self { root })
    }

    /// Opens the Git repository if `git` is available and `sketch_dir` is inside a repository.
    pub async fn open_optional(sketch_dir: &str) -> Result<Option<Self>, String> {
        if !is_git_available().await {
            return Ok(None);
        }
        let dir = validate_sketch_dir_async(sketch_dir).await?;
        Ok(find_repo_root(&dir).await?.map(|root| Self { root }))
    }

    pub async fn run(
        &self,
        args: &[&str],
        timeout_secs: u64,
        extra_env: Option<(&str, &str)>,
    ) -> Result<(bool, String, String), String> {
        run_git_in(&self.root, args, timeout_secs, extra_env).await
    }

    pub async fn current_branch(&self) -> Result<Option<String>, String> {
        let (b_ok, b_out, _) = self
            .run(
                &["symbolic-ref", "--short", "HEAD"],
                LOCAL_GIT_TIMEOUT_SECS,
                None,
            )
            .await?;
        if b_ok && !b_out.trim().is_empty() {
            return Ok(Some(b_out.trim().to_string()));
        }
        let (h_ok, h_out, _) = self
            .run(
                &["rev-parse", "--short", "HEAD"],
                LOCAL_GIT_TIMEOUT_SECS,
                None,
            )
            .await?;
        if h_ok && !h_out.trim().is_empty() {
            Ok(Some(format!("HEAD ({})", h_out.trim())))
        } else {
            Ok(Some("main".to_string()))
        }
    }
}

pub async fn run_git_in(
    cwd: &Path,
    args: &[&str],
    timeout_secs: u64,
    extra_env: Option<(&str, &str)>,
) -> Result<(bool, String, String), String> {
    let mut spec = ProcessSpec::new("git")
        .cwd(cwd)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .timeout(Duration::from_secs(timeout_secs));

    if timeout_secs == NETWORK_GIT_TIMEOUT_SECS {
        let needs_github_token = run_captured(
            ProcessSpec::new("git")
                .cwd(cwd)
                .args(["remote", "-v"])
                .timeout(Duration::from_secs(2)),
        )
        .await
        .map(|o| o.stdout.to_ascii_lowercase().contains("github.com"))
        .unwrap_or(false);

        let token = if needs_github_token {
            tokio::time::timeout(
                Duration::from_secs(2),
                tokio::task::spawn_blocking(crate::engine::github_auth::get_stored_github_token),
            )
            .await
            .ok()
            .and_then(|res| res.ok())
            .flatten()
        } else {
            None
        };
        if let Some(token) = token {
            let header = crate::engine::github_auth::build_github_https_extraheader(&token);
            spec = spec
                .env("GIT_CONFIG_COUNT", "1")
                .env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraheader")
                .env("GIT_CONFIG_VALUE_0", header);
        }
    }

    if let Some((k, v)) = extra_env {
        spec = spec.env(k, v);
    }

    let out = run_captured(spec).await.map_err(|e| match e {
        AppError::NotFound(_) => {
            "Git CLI ('git') was not found on PATH. Install Git to use Source Control features."
                .to_string()
        }
        AppError::Timeout(_) => format!("Git command timed out after {}s.", timeout_secs),
        other => format!("Git process error: {}", other),
    })?;

    Ok((out.success, out.stdout, out.stderr))
}

pub async fn is_git_available() -> bool {
    run_captured(
        ProcessSpec::new("git")
            .arg("--version")
            .timeout(Duration::from_secs(3)),
    )
    .await
    .map(|o| o.success)
    .unwrap_or(false)
}

pub async fn validate_sketch_dir_async(sketch_dir: &str) -> Result<PathBuf, String> {
    let owned = sketch_dir.to_string();
    tokio::task::spawn_blocking(move || validate_sketch_dir(&owned))
        .await
        .map_err(|e| format!("Failed to validate sketch directory: {}", e))?
}

pub fn validate_sketch_dir(sketch_dir: &str) -> Result<PathBuf, String> {
    let trimmed = sketch_dir.trim();
    if trimmed.is_empty() {
        return Err("Active sketch directory is empty.".to_string());
    }
    let canon = std::fs::canonicalize(trimmed)
        .map_err(|e| format!("Invalid sketch directory '{}': {}", trimmed, e))?;
    if !canon.is_dir() {
        return Err(format!("'{}' is not a directory.", trimmed));
    }
    Ok(canon)
}

pub fn ensure_embedded_gitignore_at(repo_root: &Path) -> Result<bool, String> {
    let gitignore_path = repo_root.join(".gitignore");
    if !gitignore_path.exists() {
        std::fs::write(&gitignore_path, EMBEDDED_GITIGNORE_TEMPLATE)
            .map_err(|e| format!("Failed to write .gitignore: {}", e))?;
        return Ok(true);
    }
    let existing = std::fs::read_to_string(&gitignore_path)
        .map_err(|e| format!("Failed to read .gitignore: {}", e))?;
    let mut additions = Vec::new();
    for line in EMBEDDED_GITIGNORE_TEMPLATE.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !existing.lines().any(|l| l.trim() == trimmed) {
            additions.push(trimmed.to_string());
        }
    }
    if additions.is_empty() {
        return Ok(false);
    }
    let mut updated = existing;
    if !updated.ends_with('\n') && !updated.is_empty() {
        updated.push('\n');
    }
    updated.push_str(&additions.join("\n"));
    updated.push('\n');
    std::fs::write(&gitignore_path, updated)
        .map_err(|e| format!("Failed to update .gitignore: {}", e))?;
    Ok(true)
}

pub async fn ensure_embedded_gitignore(sketch_dir: &str) -> Result<bool, String> {
    let dir = validate_sketch_dir_async(sketch_dir).await?;
    let root = match GitRepo::open_optional(sketch_dir).await? {
        Some(repo) => repo.root,
        None => dir,
    };
    tokio::task::spawn_blocking(move || ensure_embedded_gitignore_at(&root))
        .await
        .map_err(|e| format!("Failed to update .gitignore: {}", e))?
}

pub async fn git_repo_info(sketch_dir: &str) -> Result<GitRepoInfo, String> {
    if !is_git_available().await {
        return Ok(GitRepoInfo {
            git_available: false,
            is_repo: false,
            repo_root: None,
            branch: None,
            has_gitignore: false,
            error: Some("Git CLI ('git') is not installed on PATH.".to_string()),
        });
    }

    let dir = validate_sketch_dir_async(sketch_dir).await?;
    let Some(root_path) = find_repo_root(&dir).await? else {
        let has_gitignore = tokio::fs::try_exists(dir.join(".gitignore"))
            .await
            .unwrap_or(false);
        return Ok(GitRepoInfo {
            git_available: true,
            is_repo: false,
            repo_root: None,
            branch: None,
            has_gitignore,
            error: None,
        });
    };

    let repo_root = root_path.to_string_lossy().into_owned();
    let repo = GitRepo { root: root_path };
    let branch = repo.current_branch().await?;
    let has_gitignore = tokio::fs::try_exists(repo.root.join(".gitignore"))
        .await
        .unwrap_or(false);

    Ok(GitRepoInfo {
        git_available: true,
        is_repo: true,
        repo_root: Some(repo_root),
        branch,
        has_gitignore,
        error: None,
    })
}

pub async fn git_init_repo(sketch_dir: &str) -> Result<GitRepoInfo, String> {
    let dir = validate_sketch_dir_async(sketch_dir).await?;
    let (ok, _, stderr) = run_git_in(&dir, &["init"], LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("git init failed: {}", stderr.trim()));
    }
    tokio::task::spawn_blocking(move || ensure_embedded_gitignore_at(&dir))
        .await
        .map_err(|e| format!("Failed to create .gitignore: {}", e))??;
    git_repo_info(sketch_dir).await
}
