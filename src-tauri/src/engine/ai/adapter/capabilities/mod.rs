mod cloud;
mod local;

use super::detection::{
    extract_billion_params, is_anthropic_endpoint, is_gemini_endpoint, is_groq_endpoint,
    is_ollama_endpoint, is_openrouter_endpoint, is_vllm_endpoint, model_supports_reasoning_effort,
    model_supports_vision,
};
use super::types::ProviderCapabilities;

/// Precomputed inputs shared by every provider-family capability branch.
pub(super) struct CapabilityInputs<'a> {
    /// Lowercased provider id.
    pub provider: &'a str,
    /// Raw base URL (predicates normalize it themselves).
    pub base_url: &'a str,
    /// Lowercased model id without any `vendor/` prefix.
    pub base_model: &'a str,
    pub params_b: Option<f32>,
    pub vision: bool,
    pub reasoning_effort: bool,
}

pub fn resolve_provider_capabilities(
    provider_id: &str,
    base_url: &str,
    model: &str,
) -> ProviderCapabilities {
    let p = provider_id.trim().to_ascii_lowercase();
    let m = model.trim().to_ascii_lowercase();
    let base_model = m.rsplit('/').next().unwrap_or(&m);
    let inputs = CapabilityInputs {
        provider: &p,
        base_url,
        base_model,
        params_b: extract_billion_params(&m),
        vision: model_supports_vision(&p, &m),
        reasoning_effort: model_supports_reasoning_effort(&p, base_url, base_model),
    };

    if is_openrouter_endpoint(&p, base_url) {
        return cloud::openrouter(&inputs);
    }
    if is_anthropic_endpoint(&p, base_url, base_model) {
        return cloud::anthropic(&inputs);
    }
    if is_ollama_endpoint(&p, base_url) || p == "local" {
        return local::ollama(&inputs);
    }
    if is_groq_endpoint(&p, base_url) {
        return cloud::groq(&inputs);
    }
    if is_gemini_endpoint(&p, base_url, base_model) {
        return cloud::gemini(&inputs);
    }
    if is_vllm_endpoint(&p, base_url) {
        return local::vllm_lmstudio(&inputs);
    }
    if cloud::matches_openai_family(&inputs) {
        return cloud::openai(&inputs);
    }
    if cloud::matches_nvidia_endpoint(&inputs) {
        return cloud::nvidia(&inputs);
    }
    local::generic(&inputs)
}
