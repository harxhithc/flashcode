use super::map_policy_or_err;
use crate::engine::error::AppError;
use crate::engine::git::{
    self, GitBranchInfo, GitFileDiff, GitRepoInfo, GitStatusSummary, GitWatchStatus,
};
use crate::state::AppState;
use std::future::Future;
use tauri::{AppHandle, State};

fn map_git_err(e: String) -> AppError {
    map_policy_or_err(e, AppError::Git)
}

fn map_github_err(e: String) -> AppError {
    if e.contains("keychain") || e.contains("keyring") || e.contains("Secret") {
        AppError::Keychain(e)
    } else {
        map_policy_or_err(e, AppError::Network)
    }
}

async fn run_git_mut<T, F>(
    state: &State<'_, AppState>,
    sketch_dir: &str,
    reason: &str,
    fut: F,
) -> Result<T, AppError>
where
    F: Future<Output = Result<T, String>>,
{
    let res = fut.await.map_err(map_git_err)?;
    state
        .git_watcher
        .notify_path_changed(sketch_dir, reason)
        .await;
    Ok(res)
}

#[tauri::command]
pub async fn git_watch_workspace(
    state: State<'_, AppState>,
    app: AppHandle,
    window_label: Option<String>,
    sketch_dir: String,
) -> Result<GitWatchStatus, AppError> {
    let label = window_label.unwrap_or_else(|| "main".to_string());
    Ok(state
        .git_watcher
        .watch_workspace(&label, &sketch_dir, Some(app))
        .await)
}

#[tauri::command]
pub async fn git_repo_info(sketch_dir: String) -> Result<GitRepoInfo, AppError> {
    git::git_repo_info(&sketch_dir).await.map_err(map_git_err)
}

#[tauri::command]
pub async fn git_init_repo(
    state: State<'_, AppState>,
    sketch_dir: String,
) -> Result<GitRepoInfo, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_init_repo(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_ensure_gitignore(
    state: State<'_, AppState>,
    sketch_dir: String,
) -> Result<bool, AppError> {
    let updated = git::ensure_embedded_gitignore(&sketch_dir)
        .await
        .map_err(map_git_err)?;
    if updated {
        state
            .git_watcher
            .notify_path_changed(&sketch_dir, "git")
            .await;
    }
    Ok(updated)
}

#[tauri::command]
pub async fn git_status(sketch_dir: String) -> Result<GitStatusSummary, AppError> {
    git::git_status(&sketch_dir).await.map_err(map_git_err)
}

#[tauri::command]
pub async fn git_stage_files(
    state: State<'_, AppState>,
    sketch_dir: String,
    paths: Vec<String>,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_stage_files(&sketch_dir, paths),
    )
    .await
}

#[tauri::command]
pub async fn git_unstage_files(
    state: State<'_, AppState>,
    sketch_dir: String,
    paths: Vec<String>,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_unstage_files(&sketch_dir, paths),
    )
    .await
}

#[tauri::command]
pub async fn git_discard_file(
    state: State<'_, AppState>,
    sketch_dir: String,
    path: String,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_discard_file(&sketch_dir, path),
    )
    .await
}

#[tauri::command]
pub async fn git_file_diff(
    sketch_dir: String,
    file_path: String,
    staged: bool,
) -> Result<GitFileDiff, AppError> {
    git::git_file_diff(&sketch_dir, file_path, staged)
        .await
        .map_err(map_git_err)
}

#[tauri::command]
pub async fn git_staged_diff_text(sketch_dir: String) -> Result<String, AppError> {
    git::git_staged_diff_text(&sketch_dir)
        .await
        .map_err(map_git_err)
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    sketch_dir: String,
    message: String,
) -> Result<String, AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_commit(&sketch_dir, message),
    )
    .await
}

#[tauri::command]
pub async fn git_list_branches(sketch_dir: String) -> Result<Vec<GitBranchInfo>, AppError> {
    git::git_list_branches(&sketch_dir)
        .await
        .map_err(map_git_err)
}

#[tauri::command]
pub async fn git_checkout_branch(
    state: State<'_, AppState>,
    sketch_dir: String,
    branch: String,
    create: bool,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_checkout_branch(&sketch_dir, branch, create),
    )
    .await
}

#[tauri::command]
pub async fn git_pull(state: State<'_, AppState>, sketch_dir: String) -> Result<String, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_pull(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_push(state: State<'_, AppState>, sketch_dir: String) -> Result<String, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_push(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_publish_branch(
    state: State<'_, AppState>,
    sketch_dir: String,
) -> Result<String, AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_publish_branch(&sketch_dir),
    )
    .await
}

#[tauri::command]
pub async fn git_publish_to_github(
    state: State<'_, AppState>,
    sketch_dir: String,
    repo_name: String,
    private: bool,
) -> Result<String, AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_publish_to_github(&sketch_dir, repo_name, private),
    )
    .await
}

#[tauri::command]
pub async fn git_add_remote(
    state: State<'_, AppState>,
    sketch_dir: String,
    name: String,
    url: String,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_add_remote(&sketch_dir, name, url),
    )
    .await
}

#[tauri::command]
pub async fn git_fetch(state: State<'_, AppState>, sketch_dir: String) -> Result<String, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_fetch(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_sync(state: State<'_, AppState>, sketch_dir: String) -> Result<String, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_sync(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_stash_push(
    state: State<'_, AppState>,
    sketch_dir: String,
    message: Option<String>,
) -> Result<String, AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "git",
        git::git_stash_push(&sketch_dir, message),
    )
    .await
}

#[tauri::command]
pub async fn git_stash_pop(
    state: State<'_, AppState>,
    sketch_dir: String,
) -> Result<String, AppError> {
    run_git_mut(&state, &sketch_dir, "git", git::git_stash_pop(&sketch_dir)).await
}

#[tauri::command]
pub async fn git_commit_graph(
    sketch_dir: String,
    limit: Option<usize>,
) -> Result<Vec<git::GitCommitGraphEntry>, AppError> {
    git::git_commit_graph(&sketch_dir, limit.unwrap_or(15))
        .await
        .map_err(map_git_err)
}

#[tauri::command]
pub async fn git_create_checkpoint(
    sketch_dir: String,
    label: String,
) -> Result<Option<String>, AppError> {
    git::git_create_checkpoint(&sketch_dir, label)
        .await
        .map_err(map_git_err)
}

#[tauri::command]
pub async fn git_restore_checkpoint(
    state: State<'_, AppState>,
    sketch_dir: String,
    checkpoint_id: String,
) -> Result<(), AppError> {
    run_git_mut(
        &state,
        &sketch_dir,
        "checkpoint",
        git::git_restore_checkpoint(&sketch_dir, checkpoint_id),
    )
    .await
}

#[tauri::command]
pub async fn github_login_with_token(
    token: String,
    auth_method: Option<String>,
) -> Result<crate::engine::github_auth::GitHubUserSession, AppError> {
    crate::engine::github_auth::github_login_with_token(token, auth_method)
        .await
        .map_err(map_github_err)
}

#[tauri::command]
pub async fn github_import_gh_cli(
) -> Result<crate::engine::github_auth::GitHubUserSession, AppError> {
    crate::engine::github_auth::github_import_gh_cli()
        .await
        .map_err(map_github_err)
}

#[tauri::command]
pub async fn github_get_session(
) -> Result<Option<crate::engine::github_auth::GitHubUserSession>, AppError> {
    crate::engine::github_auth::github_get_session()
        .await
        .map_err(map_github_err)
}

#[tauri::command]
pub async fn github_logout() -> Result<(), AppError> {
    crate::engine::github_auth::github_logout()
        .await
        .map_err(map_github_err)
}

#[tauri::command]
pub async fn github_has_gh_cli() -> bool {
    crate::engine::github_auth::github_has_gh_cli().await
}
