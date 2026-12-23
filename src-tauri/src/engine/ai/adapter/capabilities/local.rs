use super::super::detection::{is_hybrid_thinking_model, is_lmstudio_endpoint};
use super::super::types::{
    ProtocolFamily, ProviderCapabilities, RateLimitClass, SchemaComplexity, ThinkingControlDialect,
    ToolDialect,
};
use super::CapabilityInputs;

pub(super) fn ollama(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let is_large = input.params_b.is_some_and(|b| b > 14.0);
    let is_hybrid = is_hybrid_thinking_model(input.base_model);
    ProviderCapabilities {
        protocol_family: ProtocolFamily::Ollama,
        tool_dialect: if is_large {
            ToolDialect::Ollama
        } else {
            ToolDialect::None
        },
        requires_tool_result_name: false,
        max_tools: if is_large { 16 } else { 0 },
        schema_complexity: SchemaComplexity::Simple,
        context_window: if is_large { 32_768 } else { 16_384 },
        max_output_tokens: if input.params_b.is_some_and(|b| b >= 70.0) {
            8_192
        } else if is_large {
            4_096
        } else {
            2_048
        },
        rate_limit_class: RateLimitClass::Standard,
        supports_native_tools: is_large,
        supports_vision: input.vision,
        small_model_mode: !is_large,
        supports_reasoning_effort: false,
        supports_thinking_toggle: is_hybrid,
        thinking_control_dialect: if is_hybrid {
            ThinkingControlDialect::OllamaThinkFlag
        } else {
            ThinkingControlDialect::None
        },
    }
}

pub(super) fn vllm_lmstudio(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let is_small = input.params_b.is_some_and(|b| b <= 14.0)
        || (input.provider == "lmstudio" && input.base_model == "local-model");
    let is_hybrid = is_hybrid_thinking_model(input.base_model)
        || (is_lmstudio_endpoint(input.provider, input.base_url)
            && (input.base_model.is_empty() || input.base_model == "local-model"));
    ProviderCapabilities {
        max_tools: if is_small { 8 } else { 24 },
        schema_complexity: if is_small {
            SchemaComplexity::Simple
        } else {
            SchemaComplexity::Standard
        },
        max_output_tokens: if is_small { 2_048 } else { 4_096 },
        supports_vision: input.vision,
        small_model_mode: is_small,
        supports_thinking_toggle: is_hybrid,
        thinking_control_dialect: if is_hybrid {
            ThinkingControlDialect::ChatTemplateEnableThinking
        } else {
            ThinkingControlDialect::None
        },
        ..ProviderCapabilities::openai_base(ToolDialect::Vllm)
    }
}

pub(super) fn generic(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let is_small = input.params_b.is_some_and(|b| b <= 14.0);
    let is_loopback_local = crate::engine::policy::extract_url_host(input.base_url)
        .is_some_and(|host| crate::engine::policy::is_loopback_host(&host));
    let is_hybrid = is_loopback_local && is_hybrid_thinking_model(input.base_model);
    ProviderCapabilities {
        max_tools: if is_small { 8 } else { 32 },
        schema_complexity: if is_small {
            SchemaComplexity::Simple
        } else {
            SchemaComplexity::Standard
        },
        max_output_tokens: if is_small { 2_048 } else { 4_096 },
        supports_vision: input.vision,
        small_model_mode: is_small,
        supports_thinking_toggle: is_hybrid,
        thinking_control_dialect: if is_hybrid {
            ThinkingControlDialect::ChatTemplateEnableThinking
        } else {
            ThinkingControlDialect::None
        },
        ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
    }
}
