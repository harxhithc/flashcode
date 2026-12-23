use crate::engine::ai::AiChatMessage;

use crate::engine::ai::adapter;

/// Returns `true` when the target provider is a local/self-hosted inference
/// runtime (LM Studio, Ollama, vLLM, or any loopback endpoint).
pub fn is_local_ai_provider(provider_id: &str, base_url: &str) -> bool {
    let pid = provider_id.trim().to_ascii_lowercase();
    if matches!(pid.as_str(), "lmstudio" | "ollama" | "vllm" | "local")
        || is_lmstudio_provider(provider_id, base_url)
        || adapter::is_ollama_endpoint(provider_id, base_url)
        || adapter::is_vllm_endpoint(provider_id, base_url)
    {
        return true;
    }
    crate::engine::policy::extract_url_host(base_url)
        .is_some_and(|host| crate::engine::policy::is_loopback_host(&host))
}
fn build_v1_url(base_url: &str, path: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/v1") || trimmed.contains("/v1/") {
        format!("{}/{}", trimmed, path)
    } else {
        format!("{}/v1/{}", trimmed, path)
    }
}

pub(super) fn build_chat_completions_url(base_url: &str) -> String {
    build_v1_url(base_url, "chat/completions")
}

pub(super) fn build_models_url(base_url: &str) -> String {
    build_v1_url(base_url, "models")
}
pub fn is_lmstudio_provider(provider_id: &str, base_url: &str) -> bool {
    adapter::is_lmstudio_endpoint(provider_id, base_url)
}
pub(super) fn normalize_base_url(base_url: &str) -> String {
    base_url.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub(super) fn normalize_slot_key(base_url: &str) -> String {
    let trimmed = base_url.trim().to_ascii_lowercase();
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
        format!("{}://{}", scheme, authority)
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
}
pub(super) fn strip_data_uri_prefix(data_uri: &str) -> &str {
    data_uri
        .split_once(";base64,")
        .map(|(_, b64)| b64)
        .unwrap_or(data_uri)
}

pub(super) fn is_anthropic_provider(provider_id: &str, base_url: &str) -> bool {
    adapter::is_anthropic_endpoint(provider_id, base_url, "")
}

pub(super) fn is_ollama_native_vision(
    provider_id: &str,
    base_url: &str,
    messages: &[AiChatMessage],
) -> bool {
    let has_images = messages
        .iter()
        .any(|m| m.images.as_ref().is_some_and(|imgs| !imgs.is_empty()));
    has_images && adapter::is_ollama_endpoint(provider_id, base_url)
}

pub(super) fn build_anthropic_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/v1") {
        format!("{}/messages", trimmed)
    } else {
        format!("{}/v1/messages", trimmed)
    }
}

pub(super) fn build_ollama_chat_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let root = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
    format!("{}/api/chat", root)
}
