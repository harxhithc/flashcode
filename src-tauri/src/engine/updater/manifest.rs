use crate::engine::error::AppError;
use reqwest::header::{ACCEPT, RETRY_AFTER};
use reqwest::redirect::Policy as RedirectPolicy;
use reqwest::{Client, StatusCode, Url};
use std::time::Duration;

const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
const MAX_REDIRECTS: usize = 10;
const MAX_CHECK_ATTEMPTS: usize = 3;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RETRY_AFTER_SECS: u64 = 15;
const USER_AGENT: &str = "FlashCode-IDE-Updater/1.0";

pub(super) fn build_updater_client(https_only: bool) -> Result<Client, AppError> {
    let redirect = RedirectPolicy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        if https_only && attempt.url().scheme() != "https" {
            return attempt.error("insecure redirect target blocked (HTTPS required)");
        }
        attempt.follow()
    });
    Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .tcp_nodelay(true)
        .user_agent(USER_AGENT)
        .redirect(redirect)
        .build()
        .map_err(|e| AppError::Network(format!("Failed to initialize updater HTTP client: {}", e)))
}

pub(super) fn parse_retry_after(resp: &reqwest::Response) -> Option<Duration> {
    let raw = resp.headers().get(RETRY_AFTER)?.to_str().ok()?.trim();
    let secs = raw.parse::<u64>().ok()?;
    Some(Duration::from_secs(secs.min(MAX_RETRY_AFTER_SECS)))
}

pub(super) fn is_retryable_status(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::REQUEST_TIMEOUT
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::INTERNAL_SERVER_ERROR
            | StatusCode::BAD_GATEWAY
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT
    )
}

pub(super) fn is_security_error(err: &AppError) -> bool {
    matches!(err, AppError::PolicyBlocked(_)) || {
        let msg = err.to_string().to_ascii_lowercase();
        msg.contains("signature")
            || msg.contains("minisign")
            || msg.contains("signed for version")
            || msg.contains("does not specify the version")
    }
}

pub(super) fn map_updater_plugin_error(err: tauri_plugin_updater::Error) -> AppError {
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if lower.contains("signature")
        || lower.contains("minisign")
        || lower.contains("signed for version")
        || lower.contains("does not specify the version")
        || lower.contains("not found in the response")
        || lower.contains("insecure")
    {
        AppError::InvalidInput(msg)
    } else if lower.contains("authentication") {
        AppError::PolicyBlocked(msg)
    } else {
        AppError::Network(msg)
    }
}

pub(super) async fn fetch_manifest_with_retry(
    client: &Client,
    endpoints: &[Url],
    per_attempt_timeout: Duration,
    require_https: bool,
) -> Result<Option<serde_json::Value>, AppError> {
    let mut last_err: Option<AppError> = None;

    for endpoint in endpoints {
        if require_https && endpoint.scheme() != "https" {
            last_err = Some(AppError::PolicyBlocked(format!(
                "Insecure updater endpoint rejected (HTTPS required): {}",
                endpoint
            )));
            continue;
        }

        for attempt in 1..=MAX_CHECK_ATTEMPTS {
            let res = client
                .get(endpoint.clone())
                .header(ACCEPT, "application/json")
                .timeout(per_attempt_timeout)
                .send()
                .await;

            match res {
                Ok(resp) => {
                    let status = resp.status();
                    if status == StatusCode::NO_CONTENT {
                        return Ok(None);
                    }
                    if status.is_success() {
                        match read_bounded_json(resp, per_attempt_timeout).await {
                            Ok(val) => return Ok(Some(val)),
                            Err(err) => last_err = Some(err),
                        }
                    } else if is_retryable_status(status) && attempt < MAX_CHECK_ATTEMPTS {
                        let delay = parse_retry_after(&resp)
                            .unwrap_or_else(|| Duration::from_secs(attempt as u64));
                        last_err = Some(AppError::Network(format!(
                            "Update server returned HTTP {} while checking manifest.",
                            status.as_u16()
                        )));
                        tokio::time::sleep(delay).await;
                        continue;
                    } else {
                        last_err = Some(AppError::Network(format!(
                            "Update server returned HTTP {} while checking manifest.",
                            status.as_u16()
                        )));
                        break;
                    }
                }
                Err(err) => {
                    last_err = Some(AppError::Network(format!(
                        "Failed to reach update server: {}",
                        err
                    )));
                }
            }

            if attempt < MAX_CHECK_ATTEMPTS {
                tokio::time::sleep(Duration::from_secs(attempt as u64)).await;
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        AppError::Network("Unable to fetch update manifest from configured endpoints.".to_string())
    }))
}

async fn read_bounded_json(
    mut resp: reqwest::Response,
    stall_timeout: Duration,
) -> Result<serde_json::Value, AppError> {
    if let Some(len) = resp.content_length() {
        if len > MAX_MANIFEST_BYTES as u64 {
            return Err(AppError::InvalidInput(
                "Update manifest exceeded maximum allowed size.".to_string(),
            ));
        }
    }
    let mut buf = Vec::new();
    loop {
        let next = tokio::time::timeout(stall_timeout, resp.chunk())
            .await
            .map_err(|_| AppError::Timeout("Timed out reading update manifest.".to_string()))?
            .map_err(|e| AppError::Network(format!("Error reading update manifest: {}", e)))?;
        let Some(chunk) = next else { break };
        if buf.len().saturating_add(chunk.len()) > MAX_MANIFEST_BYTES {
            return Err(AppError::InvalidInput(
                "Update manifest exceeded maximum allowed size.".to_string(),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf)
        .map_err(|e| AppError::InvalidInput(format!("Invalid release manifest JSON: {}", e)))
}
