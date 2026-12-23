mod anthropic;
mod ollama;
mod openai;

use super::endpoints::{is_anthropic_provider, is_ollama_native_vision};
use crate::engine::ai::adapter::{
    is_hybrid_thinking_model, resolve_provider_capabilities, ProviderCapabilities,
};
use crate::engine::ai::{AiChatHttpRequest, AiToolCall};

/// Pre-computed, protocol-independent request facts shared by every payload
/// serializer branch.
pub(super) struct PayloadContext {
    pub caps: ProviderCapabilities,
    pub temp: f32,
    pub max_tokens: u32,
    pub enable_tools: bool,
    pub thinking_mode: Option<String>,
    pub reasoning_effort: Option<String>,
    pub base_model: String,
    pub is_hybrid_model: bool,
}

impl PayloadContext {
    pub(super) fn new(req: &AiChatHttpRequest) -> Self {
        let caps = resolve_provider_capabilities(&req.provider_id, &req.base_url, &req.model);
        let temp = req.temperature.unwrap_or(0.3);
        let max_tokens = req
            .max_tokens
            .unwrap_or(1500)
            .clamp(1, caps.max_output_tokens as u32);
        let enable_tools = req.enable_tools.unwrap_or(false) && caps.supports_native_tools;

        let thinking_mode = req
            .thinking_mode
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .filter(|s| !s.is_empty());
        let reasoning_effort = req
            .reasoning_effort
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .filter(|s| !s.is_empty());
        let model_lower = req.model.trim().to_ascii_lowercase();
        let base_model = model_lower
            .rsplit('/')
            .next()
            .unwrap_or(&model_lower)
            .to_string();
        let is_hybrid_model = is_hybrid_thinking_model(&base_model);

        Self {
            caps,
            temp,
            max_tokens,
            enable_tools,
            thinking_mode,
            reasoning_effort,
            base_model,
            is_hybrid_model,
        }
    }
}

const GEMINI_THOUGHT_SIG_FALLBACK: &str = "skip_thought_signature_validator";

pub(in crate::engine::ai::providers) fn resolve_gemini_extra_content(
    tc: &AiToolCall,
) -> serde_json::Value {
    let mut base = tc
        .extra_content
        .as_ref()
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    let mut google = base
        .get("google")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    let has_sig = google
        .get("thought_signature")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty());

    if !has_sig {
        google.insert(
            "thought_signature".to_string(),
            serde_json::Value::String(GEMINI_THOUGHT_SIG_FALLBACK.to_string()),
        );
    }

    base.insert("google".to_string(), serde_json::Value::Object(google));
    serde_json::Value::Object(base)
}

pub(in crate::engine::ai::providers) fn parse_openai_tool_extra_content(
    tc: &serde_json::Value,
) -> Option<serde_json::Value> {
    if let Some(ec) = tc.get("extra_content").filter(|v| !v.is_null()) {
        return Some(ec.clone());
    }
    tc.get("thought_signature")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|sig| serde_json::json!({ "google": { "thought_signature": sig } }))
}

/// Serializes a provider-agnostic chat request into the protocol-specific URL
/// and JSON body expected by the target provider.
pub fn serialize_provider_chat_payload(req: &AiChatHttpRequest) -> (String, serde_json::Value) {
    let ctx = PayloadContext::new(req);
    if is_anthropic_provider(&req.provider_id, &req.base_url) {
        return anthropic::serialize(req, &ctx);
    }
    if is_ollama_native_vision(&req.provider_id, &req.base_url, &req.messages) {
        return ollama::serialize(req, &ctx);
    }
    openai::serialize(req, &ctx)
}
