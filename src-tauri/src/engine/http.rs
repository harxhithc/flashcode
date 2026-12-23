use crate::engine::error::AppError;
use crate::engine::policy::{
    load_governance_policy, validate_git_or_network_url, GovernancePolicy,
};
use serde::Serialize;
use std::sync::OnceLock;
use std::time::Duration;

static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static SHARED_LOCAL_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// Constructs a configured `reqwest::Client` with connection pooling, rustls TLS,
/// TCP nodelay, and sensible connect timeouts (per-request timeouts govern individual calls).
pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_nodelay(true)
        .pool_idle_timeout(Some(Duration::from_secs(90)))
        .pool_max_idle_per_host(4)
        .user_agent("FlashCode-IDE/1.0")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// Returns a process-wide shared `reqwest::Client` for callers outside `AppState`.
pub fn shared_http_client() -> &'static reqwest::Client {
    SHARED_HTTP_CLIENT.get_or_init(build_http_client)
}

/// Constructs a loopback/LAN-safe `reqwest::Client` that bypasses system HTTP/HTTPS proxies
/// and uses fast connect timeouts and TCP nodelay for local LLM streaming.
pub fn build_local_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(3))
        .tcp_nodelay(true)
        .pool_idle_timeout(Some(Duration::from_secs(90)))
        .pool_max_idle_per_host(4)
        .user_agent("FlashCode-IDE/1.0")
        .build()
        .unwrap_or_else(|_| {
            reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        })
}

/// Returns a process-wide shared loopback-safe `reqwest::Client` for local AI providers.
pub fn shared_local_http_client() -> &'static reqwest::Client {
    SHARED_LOCAL_HTTP_CLIENT.get_or_init(build_local_http_client)
}

/// Loads the active governance policy on a blocking thread so async Tokio workers never block on FS I/O.
pub async fn load_policy_async() -> GovernancePolicy {
    tokio::task::spawn_blocking(load_governance_policy)
        .await
        .unwrap_or_else(|_| GovernancePolicy {
            air_gapped_mode: true,
            disable_auto_update: true,
            locked_by_admin: true,
            allowed_ai_base_urls: Vec::new(),
            policy_source: "async-join-error-failclosed".to_string(),
        })
}

/// Validates `url` against Air-Gapped governance rules and returns a `GET` `RequestBuilder`.
pub async fn get_checked_url(
    client: &reqwest::Client,
    url: &str,
    capability: &str,
) -> Result<reqwest::RequestBuilder, AppError> {
    let policy = load_policy_async().await;
    validate_git_or_network_url(url, &policy, capability)?;
    Ok(client.get(url))
}

/// Validates `url` against Air-Gapped governance rules and returns a `POST` `RequestBuilder` with a JSON body.
pub async fn post_checked_json<T: Serialize + ?Sized>(
    client: &reqwest::Client,
    url: &str,
    capability: &str,
    body: &T,
) -> Result<reqwest::RequestBuilder, AppError> {
    let policy = load_policy_async().await;
    validate_git_or_network_url(url, &policy, capability)?;
    Ok(client.post(url).json(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_http_client_succeeds() {
        let _client = build_http_client();
    }

    #[test]
    fn shared_http_client_returns_same_instance() {
        let a = shared_http_client() as *const reqwest::Client;
        let b = shared_http_client() as *const reqwest::Client;
        assert_eq!(a, b);
    }

    #[test]
    fn build_local_http_client_succeeds_and_shares_instance() {
        let _client = build_local_http_client();
        let a = shared_local_http_client() as *const reqwest::Client;
        let b = shared_local_http_client() as *const reqwest::Client;
        assert_eq!(a, b);
    }
}
