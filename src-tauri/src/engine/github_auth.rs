use crate::engine::policy::{enforce_online_allowed, load_governance_policy};
use crate::engine::secrets;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

const GITHUB_SECRET_KEY: &str = "github";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubUserSession {
    pub authenticated: bool,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub html_url: Option<String>,
    pub auth_method: String, // "pat" | "gh_cli"
}

fn session_cache_path() -> PathBuf {
    crate::engine::platform::resolve_app_config_dir().join("github_session.json")
}

fn save_session_cache(session: &GitHubUserSession) {
    let path = session_cache_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(session) {
        let _ = fs::write(path, json);
    }
}

fn load_session_cache() -> Option<GitHubUserSession> {
    let path = session_cache_path();
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<GitHubUserSession>(&raw).ok()
}

fn clear_session_cache() {
    let path = session_cache_path();
    let _ = fs::remove_file(path);
}

pub fn build_github_https_extraheader(token: &str) -> String {
    let creds = format!("x-access-token:{}", token.trim());
    format!("AUTHORIZATION: basic {}", BASE64.encode(creds.as_bytes()))
}

pub fn get_stored_github_token() -> Option<String> {
    secrets::get_api_key(GITHUB_SECRET_KEY.to_string())
        .ok()
        .flatten()
        .filter(|t| !t.trim().is_empty())
}

pub fn parse_github_user_json(
    val: &serde_json::Value,
    auth_method: &str,
) -> Result<GitHubUserSession, String> {
    let login = val
        .get("login")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub API response did not include a username.".to_string())?
        .to_string();

    let name = val
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let avatar_url = val
        .get("avatar_url")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let html_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(GitHubUserSession {
        authenticated: true,
        login,
        name,
        avatar_url,
        html_url,
        auth_method: auth_method.to_string(),
    })
}

pub async fn verify_github_token(
    token: &str,
    auth_method: &str,
) -> Result<GitHubUserSession, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("GitHub token cannot be empty.".to_string());
    }

    let url = "https://api.github.com/user";
    let resp = crate::engine::http::get_checked_url(
        crate::engine::http::shared_http_client(),
        url,
        "GitHub API access",
    )
    .await
    .map_err(|e| e.to_string())?
    .timeout(Duration::from_secs(15))
    .header("Accept", "application/vnd.github+json")
    .header("Authorization", format!("Bearer {}", trimmed))
    .send()
    .await
    .map_err(|e| format!("Failed to contact GitHub: {}", e))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        if code == 401 || code == 403 {
            return Err(
                "Invalid or expired GitHub token. Verify 'repo' and 'read:user' scopes."
                    .to_string(),
            );
        }
        return Err(format!("GitHub returned HTTP {}", code));
    }

    let parsed: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub user profile: {}", e))?;

    parse_github_user_json(&parsed, auth_method)
}

pub async fn github_login_with_token(
    token: String,
    auth_method: Option<String>,
) -> Result<GitHubUserSession, String> {
    let method = auth_method
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| "pat".to_string());
    let session = verify_github_token(&token, &method).await?;
    let session_for_cache = session.clone();
    tokio::task::spawn_blocking(move || {
        secrets::set_api_key(GITHUB_SECRET_KEY.to_string(), token)?;
        save_session_cache(&session_for_cache);
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("Failed to save GitHub session: {}", e))??;
    Ok(session)
}

pub async fn github_has_gh_cli() -> bool {
    crate::engine::process::run_captured(
        crate::engine::process::ProcessSpec::new("gh")
            .arg("--version")
            .timeout(Duration::from_secs(2)),
    )
    .await
    .map(|o| o.success)
    .unwrap_or(false)
}

pub async fn github_import_gh_cli() -> Result<GitHubUserSession, String> {
    let out = crate::engine::process::run_captured(
        crate::engine::process::ProcessSpec::new("gh")
            .args(["auth", "token"])
            .timeout(Duration::from_secs(5)),
    )
    .await
    .map_err(|e| match e {
        crate::engine::error::AppError::Timeout(_) => {
            "Timed out waiting for GitHub CLI ('gh').".to_string()
        }
        crate::engine::error::AppError::NotFound(_) => {
            "GitHub CLI ('gh') is not installed on PATH.".to_string()
        }
        other => format!("Failed to run 'gh auth token': {}", other),
    })?;

    if !out.success {
        return Err(
            "GitHub CLI ('gh') is not signed in. Run 'gh auth login' or paste a token.".to_string(),
        );
    }
    let token = out.stdout.trim().to_string();
    if token.is_empty() {
        return Err("GitHub CLI returned an empty token.".to_string());
    }
    github_login_with_token(token, Some("gh_cli".to_string())).await
}

pub async fn github_get_session() -> Result<Option<GitHubUserSession>, String> {
    let Some(token) = get_stored_github_token() else {
        clear_session_cache();
        return Ok(None);
    };
    if let Some(cached) = load_session_cache() {
        if cached.authenticated && !cached.login.is_empty() {
            return Ok(Some(cached));
        }
    }
    match verify_github_token(&token, "pat").await {
        Ok(session) => {
            save_session_cache(&session);
            Ok(Some(session))
        }
        Err(err) if err.starts_with("Invalid or expired GitHub token") => {
            clear_session_cache();
            let _ = secrets::delete_api_key(GITHUB_SECRET_KEY.to_string());
            Ok(None)
        }
        Err(err) => Err(err),
    }
}

pub async fn github_logout() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        clear_session_cache();
        secrets::delete_api_key(GITHUB_SECRET_KEY.to_string())
    })
    .await
    .map_err(|e| format!("Failed to log out of GitHub: {}", e))?
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubCreatedRepo {
    pub name: String,
    pub full_name: String,
    pub clone_url: String,
    pub html_url: String,
    pub private: bool,
}

pub fn parse_github_created_repo_json(
    val: &serde_json::Value,
) -> Result<GitHubCreatedRepo, String> {
    let name = val
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub response missing repository name.".to_string())?
        .to_string();
    let full_name = val
        .get("full_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&name)
        .to_string();
    let clone_url = val
        .get("clone_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub response missing clone_url.".to_string())?
        .to_string();
    let html_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or(&clone_url)
        .to_string();
    let private = val.get("private").and_then(|v| v.as_bool()).unwrap_or(true);
    Ok(GitHubCreatedRepo {
        name,
        full_name,
        clone_url,
        html_url,
        private,
    })
}

pub async fn github_create_repo(
    name: String,
    private: bool,
    description: Option<String>,
) -> Result<GitHubCreatedRepo, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Repository name cannot be empty.".to_string());
    }
    let token =
        get_stored_github_token().ok_or_else(|| "Please sign in to GitHub first.".to_string())?;

    let url = "https://api.github.com/user/repos";
    let policy = load_governance_policy();
    enforce_online_allowed(&policy, "GitHub API access").map_err(|e| e.to_string())?;

    let mut body = serde_json::json!({
        "name": trimmed_name,
        "private": private,
        "auto_init": false,
    });
    if let Some(desc) = description.filter(|d| !d.trim().is_empty()) {
        body["description"] = serde_json::json!(desc.trim());
    }

    let resp = crate::engine::http::post_checked_json(
        crate::engine::http::shared_http_client(),
        url,
        "GitHub repository creation",
        &body,
    )
    .await
    .map_err(|e| e.to_string())?
    .timeout(Duration::from_secs(15))
    .header("Accept", "application/vnd.github+json")
    .header("Authorization", format!("Bearer {}", token))
    .send()
    .await
    .map_err(|e| format!("Failed to contact GitHub: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let code = status.as_u16();
        if code == 401 || code == 403 {
            return Err(
                "GitHub token lacks permission to create repositories (requires 'repo' scope)."
                    .to_string(),
            );
        }
        if code == 422 {
            return Err(format!(
                "Repository '{}' already exists on your GitHub account or has an invalid name.",
                trimmed_name
            ));
        }
        return Err(format!(
            "GitHub API error (HTTP {}): {}",
            code,
            text.chars().take(160).collect::<String>()
        ));
    }

    let parsed: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("Failed to parse GitHub repository response: {}", e))?;
    parse_github_created_repo_json(&parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_basic_auth_extraheader() {
        let header = build_github_https_extraheader("ghp_test123");
        assert!(header.starts_with("AUTHORIZATION: basic "));
        let b64 = header.trim_start_matches("AUTHORIZATION: basic ");
        let decoded = String::from_utf8(BASE64.decode(b64).unwrap()).unwrap();
        assert_eq!(decoded, "x-access-token:ghp_test123");
    }

    #[test]
    fn parses_github_user_profile_json() {
        let json = serde_json::json!({
            "login": "octocat",
            "name": "The Octocat",
            "avatar_url": "https://avatars.githubusercontent.com/u/583231?v=4",
            "html_url": "https://github.com/octocat"
        });
        let session = parse_github_user_json(&json, "pat").unwrap();
        assert_eq!(session.login, "octocat");
        assert_eq!(session.name.as_deref(), Some("The Octocat"));
        assert_eq!(session.auth_method, "pat");
        assert!(session.authenticated);
    }

    #[test]
    fn parses_created_github_repo_json() {
        let json = serde_json::json!({
            "name": "esp32-blink",
            "full_name": "octocat/esp32-blink",
            "clone_url": "https://github.com/octocat/esp32-blink.git",
            "html_url": "https://github.com/octocat/esp32-blink",
            "private": true
        });
        let repo = parse_github_created_repo_json(&json).unwrap();
        assert_eq!(repo.name, "esp32-blink");
        assert_eq!(repo.clone_url, "https://github.com/octocat/esp32-blink.git");
        assert!(repo.private);
    }
}
