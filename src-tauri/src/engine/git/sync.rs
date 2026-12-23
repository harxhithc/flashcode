use super::repo::{GitRepo, LOCAL_GIT_TIMEOUT_SECS, NETWORK_GIT_TIMEOUT_SECS};
use crate::engine::http::load_policy_async;
use crate::engine::policy::{enforce_online_allowed, validate_git_or_network_url};

async fn run_network_git(
    sketch_dir: &str,
    op_label: &str,
    args: &[&str],
    format_ok: impl FnOnce(&str, &str) -> String,
) -> Result<String, String> {
    let policy = load_policy_async().await;
    enforce_online_allowed(&policy, op_label).map_err(|e| e.to_string())?;
    let repo = GitRepo::open(sketch_dir).await?;
    let (ok, stdout, stderr) = repo.run(args, NETWORK_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("{} failed: {}", op_label, stderr.trim()));
    }
    Ok(format_ok(stdout.trim(), stderr.trim()))
}

pub async fn git_pull(sketch_dir: &str) -> Result<String, String> {
    run_network_git(sketch_dir, "git pull", &["pull"], |out, _| {
        if out.is_empty() {
            "Up to date.".to_string()
        } else {
            out.to_string()
        }
    })
    .await
}

pub async fn git_push(sketch_dir: &str) -> Result<String, String> {
    run_network_git(sketch_dir, "git push", &["push"], |out, err| {
        if out.is_empty() {
            err.to_string()
        } else {
            out.to_string()
        }
    })
    .await
}

pub async fn git_publish_branch(sketch_dir: &str) -> Result<String, String> {
    let policy = load_policy_async().await;
    enforce_online_allowed(&policy, "git publish branch").map_err(|e| e.to_string())?;
    let repo = GitRepo::open(sketch_dir).await?;
    let branch = repo
        .current_branch()
        .await?
        .filter(|b| !b.is_empty() && !b.starts_with("HEAD "))
        .ok_or_else(|| "Cannot publish a detached HEAD. Checkout a branch first.".to_string())?;

    let (has_head, _, _) = repo
        .run(
            &["rev-parse", "--verify", "HEAD"],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !has_head {
        let (add_ok, _, add_err) = repo
            .run(&["add", "-A"], LOCAL_GIT_TIMEOUT_SECS, None)
            .await?;
        if !add_ok {
            return Err(format!(
                "Failed to stage files for initial commit: {}",
                add_err.trim()
            ));
        }
        let (c_ok, _, _) = repo
            .run(
                &["commit", "-m", "chore: initial commit"],
                LOCAL_GIT_TIMEOUT_SECS,
                None,
            )
            .await?;
        if !c_ok {
            let session = crate::engine::github_auth::github_get_session()
                .await
                .ok()
                .flatten();
            let fallback_name = session
                .as_ref()
                .and_then(|s| s.name.clone().or_else(|| Some(s.login.clone())))
                .unwrap_or_else(|| "FlashCode User".to_string());
            let fallback_email = session
                .as_ref()
                .map(|s| format!("{}@users.noreply.github.com", s.login))
                .unwrap_or_else(|| "flashcode@local".to_string());
            let (fc_ok, _, fc_err) = repo
                .run(
                    &[
                        "-c",
                        &format!("user.name={}", fallback_name),
                        "-c",
                        &format!("user.email={}", fallback_email),
                        "commit",
                        "--allow-empty",
                        "-m",
                        "chore: initial commit",
                    ],
                    LOCAL_GIT_TIMEOUT_SECS,
                    None,
                )
                .await?;
            if !fc_ok {
                return Err(format!(
                    "Failed to create initial commit before publishing: {}",
                    fc_err.trim()
                ));
            }
        }
    }

    let (ok, stdout, stderr) = repo
        .run(
            &["push", "-u", "origin", &branch],
            NETWORK_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    if !ok {
        return Err(format!("Publish branch failed: {}", stderr.trim()));
    }
    Ok(format!(
        "Published branch '{}' to origin. {}",
        branch,
        if stdout.trim().is_empty() {
            stderr.trim()
        } else {
            stdout.trim()
        }
    )
    .trim()
    .to_string())
}

pub async fn git_publish_to_github(
    sketch_dir: &str,
    repo_name: String,
    private: bool,
) -> Result<String, String> {
    let policy = load_policy_async().await;
    enforce_online_allowed(&policy, "publishing to GitHub").map_err(|e| e.to_string())?;
    let created = crate::engine::github_auth::github_create_repo(repo_name, private, None).await?;
    git_add_remote(sketch_dir, "origin".to_string(), created.clone_url.clone()).await?;
    git_publish_branch(sketch_dir).await?;
    Ok(format!("Published to {}", created.html_url))
}

pub async fn git_add_remote(sketch_dir: &str, name: String, url: String) -> Result<(), String> {
    let remote_name = if name.trim().is_empty() {
        "origin".to_string()
    } else {
        name.trim().to_string()
    };
    let remote_url = url.trim();
    if remote_url.is_empty() {
        return Err("Remote URL cannot be empty.".to_string());
    }
    let policy = load_policy_async().await;
    validate_git_or_network_url(remote_url, &policy, "adding git remote")
        .map_err(|e| e.to_string())?;
    let repo = GitRepo::open(sketch_dir).await?;
    let (exists, _, _) = repo
        .run(
            &["remote", "get-url", &remote_name],
            LOCAL_GIT_TIMEOUT_SECS,
            None,
        )
        .await?;
    let args: Vec<&str> = if exists {
        vec!["remote", "set-url", &remote_name, remote_url]
    } else {
        vec!["remote", "add", &remote_name, remote_url]
    };
    let (ok, _, stderr) = repo.run(&args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("Failed to configure remote: {}", stderr.trim()));
    }
    Ok(())
}

pub async fn git_fetch(sketch_dir: &str) -> Result<String, String> {
    run_network_git(
        sketch_dir,
        "git fetch",
        &["fetch", "--all", "--prune"],
        |out, err| {
            if out.is_empty() && err.is_empty() {
                "Fetched remotes.".to_string()
            } else {
                format!("{} {}", out, err).trim().to_string()
            }
        },
    )
    .await
}

pub async fn git_sync(sketch_dir: &str) -> Result<String, String> {
    let pull_msg = git_pull(sketch_dir).await?;
    let push_msg = git_push(sketch_dir).await?;
    Ok(format!(
        "Synced ({}; {})",
        pull_msg,
        if push_msg.is_empty() {
            "pushed"
        } else {
            &push_msg
        }
    ))
}

pub async fn git_stash_push(sketch_dir: &str, message: Option<String>) -> Result<String, String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let msg = message.unwrap_or_default();
    let trimmed = msg.trim();
    let args: Vec<&str> = if trimmed.is_empty() {
        vec!["stash", "push", "-u"]
    } else {
        vec!["stash", "push", "-u", "-m", trimmed]
    };
    let (ok, stdout, stderr) = repo.run(&args, LOCAL_GIT_TIMEOUT_SECS, None).await?;
    if !ok {
        return Err(format!("git stash failed: {}", stderr.trim()));
    }
    Ok(stdout.trim().to_string())
}

pub async fn git_stash_pop(sketch_dir: &str) -> Result<String, String> {
    let repo = GitRepo::open(sketch_dir).await?;
    let (ok, stdout, stderr) = repo
        .run(&["stash", "pop"], LOCAL_GIT_TIMEOUT_SECS, None)
        .await?;
    if !ok {
        return Err(format!("git stash pop failed: {}", stderr.trim()));
    }
    Ok(if stdout.trim().is_empty() {
        "Applied and dropped latest stash.".to_string()
    } else {
        stdout.trim().to_string()
    })
}
