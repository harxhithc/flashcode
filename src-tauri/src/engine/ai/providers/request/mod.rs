mod response_stream;
mod retry_loop;

pub use retry_loop::chat_completion_with_cancel_and_policy_with_sink;

use std::time::Duration;

use super::endpoints::{is_anthropic_provider, is_lmstudio_provider};
use super::stream::{await_with_cancel, StreamIoCtx};
use super::{compute_retry_delay_ms, AiRetryStatusEvent, AiTimeoutPolicy, MAX_AI_RETRIES};
use crate::engine::ai::adapter;
use crate::engine::ai::{AiChatHttpRequest, AiChatHttpResponse, AiProviderHeadersConfig};

const DEFAULT_OPENROUTER_REFERER: &str = "https://flashcodeide.com";
const DEFAULT_OPENROUTER_TITLE: &str = "FlashCode IDE";

pub(crate) fn apply_provider_auth_and_headers(
    mut builder: reqwest::RequestBuilder,
    provider_id: &str,
    base_url: &str,
    api_key: Option<&str>,
    provider_headers: Option<&AiProviderHeadersConfig>,
) -> reqwest::RequestBuilder {
    if is_anthropic_provider(provider_id, base_url) {
        if let Some(key) = api_key {
            builder = builder
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01");
        }
    } else if let Some(key) = api_key {
        builder = builder.header("Authorization", format!("Bearer {}", key));
    }
    if adapter::is_openrouter_endpoint(provider_id, base_url) {
        let referer = provider_headers
            .and_then(|h| h.http_referer.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_OPENROUTER_REFERER);
        let title = provider_headers
            .and_then(|h| h.x_title.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_OPENROUTER_TITLE);
        builder = builder
            .header("HTTP-Referer", referer)
            .header("X-Title", title);
    }
    builder
}

pub(crate) async fn resolve_keys_for_provider(
    provider_id: &str,
    explicit_key: Option<String>,
) -> Vec<String> {
    if let Some(k) = explicit_key.filter(|s| !s.trim().is_empty()) {
        return vec![k];
    }
    let pid = provider_id.to_string();
    let raw_res = tokio::task::spawn_blocking(move || crate::engine::secrets::get_api_key(pid))
        .await
        .ok();
    let Some(Ok(Some(raw))) = raw_res else {
        return Vec::new();
    };
    let trimmed = raw.trim();
    if trimmed.starts_with('[') {
        if let Ok(arr) = serde_json::from_str::<Vec<String>>(trimmed) {
            return arr
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    if trimmed.is_empty() {
        Vec::new()
    } else {
        vec![trimmed.to_string()]
    }
}

pub(crate) async fn resolve_key_for_provider(
    provider_id: &str,
    explicit_key: Option<String>,
) -> Option<String> {
    resolve_keys_for_provider(provider_id, explicit_key)
        .await
        .into_iter()
        .next()
}

pub(crate) fn classify_local_http_error(
    provider_id: &str,
    base_url: &str,
    model: &str,
    status_code: u16,
    raw_body: &str,
    summary: &str,
) -> Option<(bool, String)> {
    let lower = raw_body.to_ascii_lowercase();
    if lower.contains("no models loaded") || lower.contains("no model loaded") {
        let msg = if is_lmstudio_provider(provider_id, base_url) {
            "No model is currently loaded in LM Studio. Load a model in LM Studio (or enable JIT model loading) and retry.".to_string()
        } else {
            format!(
                "No model is currently loaded on local AI server ({}). Load a model and retry.",
                base_url
            )
        };
        return Some((true, msg));
    }
    if lower.contains("model_not_found")
        || lower.contains("model not found")
        || ((status_code == 404 || status_code == 400)
            && (lower.contains("not loaded")
                || (lower.contains("model") && lower.contains("does not exist"))))
        || (status_code == 404 && lower.contains("model"))
    {
        return Some((
            true,
            format!(
                "Model '{}' is not loaded or not found on {} ({}). Load the model or check your model selection.",
                model, base_url, summary
            ),
        ));
    }
    None
}

/// Emits the user-visible retry status event and sleeps for the computed
/// backoff delay, aborting immediately when the request is cancelled.
pub(super) async fn emit_retry_and_wait(
    io: &StreamIoCtx<'_>,
    attempt: usize,
    retry_status: Option<u16>,
    retry_after_ms: Option<u64>,
    provider_id: &str,
    model: &str,
) -> Result<(), String> {
    let delay_ms = compute_retry_delay_ms(attempt, retry_after_ms, retry_status);
    if let Some(handle) = io.app {
        use tauri::Emitter;
        let reason = match retry_status {
            Some(429) => "Rate limit hit (HTTP 429)".to_string(),
            Some(code) => format!("Provider busy (HTTP {})", code),
            None => "Request timed out".to_string(),
        };
        let _ = handle.emit(
            "ai-retry-status",
            AiRetryStatusEvent {
                attempt: attempt + 1,
                max_retries: MAX_AI_RETRIES,
                delay_ms,
                reason,
                provider_id: provider_id.to_string(),
                model: model.to_string(),
                status_code: retry_status,
            },
        );
    }
    await_with_cancel(
        tokio::time::sleep(Duration::from_millis(delay_ms)),
        io.cancel_flag,
        io.cancel_notify,
    )
    .await?;
    Ok(())
}

pub async fn chat_completion_with_client(
    req: AiChatHttpRequest,
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
) -> Result<AiChatHttpResponse, String> {
    chat_completion_with_cancel(req, app, client, None, None).await
}

pub async fn chat_completion_with_cancel(
    req: AiChatHttpRequest,
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
    cancel_flag: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    cancel_notify: Option<std::sync::Arc<tokio::sync::Notify>>,
) -> Result<AiChatHttpResponse, String> {
    chat_completion_with_cancel_and_policy(req, app, client, cancel_flag, cancel_notify, None).await
}

pub async fn chat_completion_with_cancel_and_policy(
    req: AiChatHttpRequest,
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
    cancel_flag: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    cancel_notify: Option<std::sync::Arc<tokio::sync::Notify>>,
    timeout_override: Option<AiTimeoutPolicy>,
) -> Result<AiChatHttpResponse, String> {
    chat_completion_with_cancel_and_policy_with_sink(
        req,
        app,
        None,
        client,
        cancel_flag,
        cancel_notify,
        timeout_override,
    )
    .await
}
