use crate::engine::error::AppError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GovernancePolicy {
    #[serde(default)]
    pub air_gapped_mode: bool,
    #[serde(default)]
    pub disable_auto_update: bool,
    #[serde(default)]
    pub locked_by_admin: bool,
    #[serde(default)]
    pub allowed_ai_base_urls: Vec<String>,
    #[serde(default = "default_policy_source")]
    pub policy_source: String,
}

fn default_policy_source() -> String {
    "default".to_string()
}

impl Default for GovernancePolicy {
    fn default() -> Self {
        Self {
            air_gapped_mode: false,
            disable_auto_update: false,
            locked_by_admin: false,
            allowed_ai_base_urls: Vec::new(),
            policy_source: "default".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PolicyFilePayload {
    #[serde(default, alias = "air_gapped_mode")]
    air_gapped_mode: bool,
    #[serde(default, alias = "disable_auto_update")]
    disable_auto_update: bool,
    #[serde(default, alias = "locked_by_admin")]
    locked_by_admin: Option<bool>,
    #[serde(default, alias = "allowed_ai_base_urls")]
    allowed_ai_base_urls: Vec<String>,
}

pub fn system_policy_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let program_data =
            std::env::var("PROGRAMDATA").unwrap_or_else(|_| "C:\\ProgramData".to_string());
        PathBuf::from(program_data)
            .join("FlashCode")
            .join("policy.json")
    }
    #[cfg(target_os = "macos")]
    {
        PathBuf::from("/Library/Application Support/FlashCode/policy.json")
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        PathBuf::from("/etc/flashcode/policy.json")
    }
}

pub fn user_policy_path() -> PathBuf {
    crate::engine::platform::resolve_app_config_dir().join("governance.json")
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileFingerprint {
    exists: bool,
    is_file: bool,
    mtime_nanos: u128,
    len: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PolicyCacheKey {
    sys_path: PathBuf,
    sys_fp: FileFingerprint,
    user_path: PathBuf,
    user_fp: FileFingerprint,
}

struct PolicyCacheEntry {
    key: PolicyCacheKey,
    policy: GovernancePolicy,
}

static POLICY_CACHE: OnceLock<RwLock<Option<PolicyCacheEntry>>> = OnceLock::new();

fn policy_cache() -> &'static RwLock<Option<PolicyCacheEntry>> {
    POLICY_CACHE.get_or_init(|| RwLock::new(None))
}

fn file_fingerprint(path: &Path) -> FileFingerprint {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let mtime_nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            FileFingerprint {
                exists: true,
                is_file: meta.is_file(),
                mtime_nanos,
                len: meta.len(),
            }
        }
        Err(_) => FileFingerprint {
            exists: false,
            is_file: false,
            mtime_nanos: 0,
            len: 0,
        },
    }
}

fn build_policy_cache_key(sys_path: &Path, user_path: &Path) -> PolicyCacheKey {
    PolicyCacheKey {
        sys_path: sys_path.to_path_buf(),
        sys_fp: file_fingerprint(sys_path),
        user_path: user_path.to_path_buf(),
        user_fp: file_fingerprint(user_path),
    }
}

fn compute_governance_policy_from_paths(sys_path: &Path, user_path: &Path) -> GovernancePolicy {
    if sys_path.exists() {
        match std::fs::read_to_string(sys_path) {
            Ok(raw) => match serde_json::from_str::<PolicyFilePayload>(&raw) {
                Ok(parsed) => {
                    return GovernancePolicy {
                        air_gapped_mode: parsed.air_gapped_mode,
                        disable_auto_update: parsed.disable_auto_update,
                        locked_by_admin: parsed.locked_by_admin.unwrap_or(true),
                        allowed_ai_base_urls: parsed.allowed_ai_base_urls,
                        policy_source: "system".to_string(),
                    };
                }
                Err(e) => {
                    eprintln!(
                        "[Policy] Warning: failed to parse system policy '{}', failing closed: {}",
                        sys_path.display(),
                        e
                    );
                }
            },
            Err(e) => {
                eprintln!(
                    "[Policy] Warning: failed to read system policy '{}', failing closed: {}",
                    sys_path.display(),
                    e
                );
            }
        }
        return GovernancePolicy {
            air_gapped_mode: true,
            disable_auto_update: true,
            locked_by_admin: true,
            allowed_ai_base_urls: Vec::new(),
            policy_source: "system-error-failclosed".to_string(),
        };
    }

    if user_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(user_path) {
            if let Ok(parsed) = serde_json::from_str::<PolicyFilePayload>(&raw) {
                return GovernancePolicy {
                    air_gapped_mode: parsed.air_gapped_mode,
                    disable_auto_update: parsed.disable_auto_update,
                    locked_by_admin: false,
                    allowed_ai_base_urls: parsed.allowed_ai_base_urls,
                    policy_source: "user".to_string(),
                };
            }
        }
    }

    GovernancePolicy::default()
}

pub fn load_governance_policy_from_paths(sys_path: &Path, user_path: &Path) -> GovernancePolicy {
    let key = build_policy_cache_key(sys_path, user_path);
    if let Ok(guard) = policy_cache().read() {
        if let Some(entry) = guard.as_ref() {
            if entry.key == key {
                return entry.policy.clone();
            }
        }
    }

    let policy = compute_governance_policy_from_paths(sys_path, user_path);
    if let Ok(mut guard) = policy_cache().write() {
        *guard = Some(PolicyCacheEntry {
            key,
            policy: policy.clone(),
        });
    }
    policy
}

pub fn load_governance_policy() -> GovernancePolicy {
    load_governance_policy_from_paths(&system_policy_path(), &user_policy_path())
}

pub fn set_user_air_gapped_mode(enabled: bool) -> Result<GovernancePolicy, String> {
    let sys_path = system_policy_path();
    let user_path = user_policy_path();
    set_user_air_gapped_mode_at_paths(enabled, &sys_path, &user_path)
}

pub fn set_user_air_gapped_mode_at_paths(
    enabled: bool,
    sys_path: &Path,
    user_path: &Path,
) -> Result<GovernancePolicy, String> {
    let current = load_governance_policy_from_paths(sys_path, user_path);
    if current.locked_by_admin {
        return Err(
            "Governance policy is locked by your system administrator (policy.json).".to_string(),
        );
    }

    if let Some(parent) = user_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create governance config directory: {}", e))?;
    }

    let next = GovernancePolicy {
        air_gapped_mode: enabled,
        disable_auto_update: current.disable_auto_update,
        locked_by_admin: false,
        allowed_ai_base_urls: current.allowed_ai_base_urls,
        policy_source: "user".to_string(),
    };

    let payload = PolicyFilePayload {
        air_gapped_mode: next.air_gapped_mode,
        disable_auto_update: next.disable_auto_update,
        locked_by_admin: Some(false),
        allowed_ai_base_urls: next.allowed_ai_base_urls.clone(),
    };

    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Failed to serialize governance policy: {}", e))?;
    std::fs::write(user_path, json)
        .map_err(|e| format!("Failed to save governance policy: {}", e))?;

    let key = build_policy_cache_key(sys_path, user_path);
    if let Ok(mut guard) = policy_cache().write() {
        *guard = Some(PolicyCacheEntry {
            key,
            policy: next.clone(),
        });
    }

    Ok(next)
}

/// Extracts lowercase hostname (without port) from an HTTP/HTTPS URL.
/// Rejects non-HTTP(S) schemes and handles `#` fragments, userinfo, and IPv6 literals.
pub fn extract_url_host(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed
        .host_str()?
        .trim_matches(|c| c == '[' || c == ']')
        .trim();
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "localhost"
        || h == "::1"
        || h == "127.0.0.1"
        || (h.starts_with("127.") && h.parse::<std::net::Ipv4Addr>().is_ok())
}

/// Enforces Air-Gapped Governance Policy on non-local online operations (cores, libraries, Git remotes, GitHub API).
pub fn enforce_online_allowed(policy: &GovernancePolicy, capability: &str) -> Result<(), AppError> {
    if policy.air_gapped_mode {
        return Err(AppError::PolicyBlocked(format!(
            "Blocked by Air-Gapped Mode: {} is disabled while Air-Gapped Mode is active.",
            capability
        )));
    }
    Ok(())
}

/// Enforces Air-Gapped Governance Policy on Git or network URLs (blocks `ssh://`, `git://`, `git@...`, and non-loopback HTTP/HTTPS).
pub fn validate_git_or_network_url(
    url: &str,
    policy: &GovernancePolicy,
    capability: &str,
) -> Result<(), AppError> {
    if !policy.air_gapped_mode {
        return Ok(());
    }
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("ssh://") || lower.starts_with("git://") || lower.starts_with("git@") {
        return Err(AppError::PolicyBlocked(format!(
            "Blocked by Air-Gapped Mode: {} using remote transport '{}' is prohibited.",
            capability, trimmed
        )));
    }
    if let Some(host) = extract_url_host(trimmed) {
        if is_loopback_host(&host) {
            return Ok(());
        }
    }
    Err(AppError::PolicyBlocked(format!(
        "Blocked by Air-Gapped Mode: {} to '{}' is prohibited. Only loopback endpoints are permitted.",
        capability, trimmed
    )))
}

/// Enforces Air-Gapped Governance Policy on outbound AI HTTP URLs.
pub fn validate_ai_endpoint(endpoint_url: &str, policy: &GovernancePolicy) -> Result<(), AppError> {
    if !policy.air_gapped_mode {
        return Ok(());
    }

    let host = extract_url_host(endpoint_url).ok_or_else(|| {
        AppError::PolicyBlocked(format!(
            "Blocked by Air-Gapped Mode: invalid AI endpoint URL '{}'.",
            endpoint_url
        ))
    })?;

    if is_loopback_host(&host) {
        return Ok(());
    }

    let normalized_url = endpoint_url
        .trim()
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let allowed_match = policy.allowed_ai_base_urls.iter().any(|allowed| {
        let norm_allowed = allowed.trim().trim_end_matches('/').to_ascii_lowercase();
        !norm_allowed.is_empty()
            && (normalized_url == norm_allowed
                || normalized_url.starts_with(&format!("{}/", norm_allowed)))
    });

    if allowed_match {
        return Ok(());
    }

    Err(AppError::PolicyBlocked(format!(
        "Blocked by Enterprise Air-Gapped Mode: outbound AI request to '{}' is prohibited. Only loopback endpoints (localhost / 127.0.0.1) or admin-approved base URLs are permitted.",
        host
    )))
}

/// Enforces Air-Gapped Governance Policy on outbound AI HTTP URLs (legacy `String` error wrapper).
pub fn validate_ai_endpoint_against_policy(
    endpoint_url: &str,
    policy: &GovernancePolicy,
) -> Result<(), String> {
    validate_ai_endpoint(endpoint_url, policy).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn air_gapped_mode_allows_loopback_and_blocks_external_cloud_hosts() {
        let policy = GovernancePolicy {
            air_gapped_mode: true,
            disable_auto_update: true,
            locked_by_admin: true,
            allowed_ai_base_urls: vec!["https://llm.internal.corp/v1".to_string()],
            policy_source: "system".to_string(),
        };

        assert!(validate_ai_endpoint_against_policy(
            "http://localhost:11434/v1/chat/completions",
            &policy
        )
        .is_ok());
        assert!(validate_ai_endpoint_against_policy(
            "http://127.0.0.1:11434/api/generate",
            &policy
        )
        .is_ok());
        assert!(
            validate_ai_endpoint_against_policy("http://[::1]:11434/v1/models", &policy).is_ok()
        );
        assert!(validate_ai_endpoint_against_policy(
            "https://llm.internal.corp/v1/chat/completions",
            &policy
        )
        .is_ok());

        assert!(validate_ai_endpoint_against_policy(
            "https://api.groq.com/openai/v1/chat/completions",
            &policy
        )
        .is_err());
        assert!(validate_ai_endpoint_against_policy(
            "https://api.openai.com/v1/chat/completions",
            &policy
        )
        .is_err());
        assert!(validate_ai_endpoint_against_policy(
            "https://generativelanguage.googleapis.com/v1beta/models",
            &policy
        )
        .is_err());
        assert!(validate_ai_endpoint_against_policy(
            "https://api.anthropic.com/v1/messages",
            &policy
        )
        .is_err());
        assert!(validate_ai_endpoint_against_policy(
            "https://integrate.api.nvidia.com/v1/chat/completions",
            &policy
        )
        .is_err());
    }

    #[test]
    fn system_policy_locks_out_user_override() {
        let tmp =
            std::env::temp_dir().join(format!("flashcode_policy_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let sys_path = tmp.join("policy.json");
        let user_path = tmp.join("governance.json");
        std::fs::write(
            &sys_path,
            r#"{"airGappedMode": true, "disableAutoUpdate": true, "lockedByAdmin": true}"#,
        )
        .unwrap();

        let loaded = load_governance_policy_from_paths(&sys_path, &user_path);
        assert!(loaded.air_gapped_mode);
        assert!(loaded.disable_auto_update);
        assert!(loaded.locked_by_admin);
        assert_eq!(loaded.policy_source, "system");

        assert!(set_user_air_gapped_mode_at_paths(false, &sys_path, &user_path).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn user_policy_toggles_cleanly_when_unlocked() {
        let tmp =
            std::env::temp_dir().join(format!("flashcode_user_policy_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let sys_path = tmp.join("missing_policy.json");
        let user_path = tmp.join("governance.json");

        let enabled = set_user_air_gapped_mode_at_paths(true, &sys_path, &user_path).unwrap();
        assert!(enabled.air_gapped_mode);
        assert!(!enabled.locked_by_admin);

        let reloaded = load_governance_policy_from_paths(&sys_path, &user_path);
        assert!(reloaded.air_gapped_mode);
        assert_eq!(reloaded.policy_source, "user");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn corrupt_system_policy_fails_closed() {
        let tmp =
            std::env::temp_dir().join(format!("flashcode_corrupt_policy_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let sys_path = tmp.join("policy.json");
        let user_path = tmp.join("governance.json");
        std::fs::write(&sys_path, "{ not valid json !!!").unwrap();

        let loaded = load_governance_policy_from_paths(&sys_path, &user_path);
        assert!(loaded.air_gapped_mode);
        assert!(loaded.disable_auto_update);
        assert!(loaded.locked_by_admin);
        assert_eq!(loaded.policy_source, "system-error-failclosed");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn extract_url_host_rejects_fragments_and_non_http_schemes() {
        assert_eq!(
            extract_url_host("https://evil.com#@localhost/v1").as_deref(),
            Some("evil.com")
        );
        assert_eq!(extract_url_host("ftp://localhost/file"), None);
        assert_eq!(extract_url_host("file:///etc/passwd"), None);
        assert_eq!(extract_url_host("ssh://git@github.com/org/repo"), None);
        assert_eq!(
            extract_url_host("http://[::1]:11434/v1").as_deref(),
            Some("::1")
        );
    }

    #[test]
    fn enforce_online_allowed_and_git_url_block_in_air_gapped_mode() {
        let policy = GovernancePolicy {
            air_gapped_mode: true,
            disable_auto_update: true,
            locked_by_admin: true,
            allowed_ai_base_urls: Vec::new(),
            policy_source: "system".to_string(),
        };
        assert!(matches!(
            enforce_online_allowed(&policy, "board core installation"),
            Err(AppError::PolicyBlocked(_))
        ));
        assert!(matches!(
            validate_git_or_network_url("ssh://git@github.com/a/b.git", &policy, "git"),
            Err(AppError::PolicyBlocked(_))
        ));
        assert!(matches!(
            validate_git_or_network_url("git@github.com:a/b.git", &policy, "git"),
            Err(AppError::PolicyBlocked(_))
        ));
        assert!(matches!(
            validate_git_or_network_url("https://github.com/a/b.git", &policy, "git"),
            Err(AppError::PolicyBlocked(_))
        ));
        assert!(
            validate_git_or_network_url("http://127.0.0.1:3000/a/b.git", &policy, "git").is_ok()
        );
    }
}
