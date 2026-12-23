use super::super::detection::is_hybrid_thinking_model;
use super::super::types::{
    ProtocolFamily, ProviderCapabilities, RateLimitClass, SchemaComplexity, ThinkingControlDialect,
    ToolDialect,
};
use super::CapabilityInputs;

pub(super) fn openrouter(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let clean_base = input
        .base_model
        .split(':')
        .next()
        .unwrap_or(input.base_model);
    let is_small = input.params_b.is_some_and(|b| b <= 14.0);
    let context_window = if clean_base.starts_with("gemini-") || clean_base.starts_with("gpt-4.1") {
        1_000_000
    } else if clean_base.starts_with("claude-")
        || clean_base.starts_with("o1")
        || clean_base.starts_with("o3")
        || clean_base.starts_with("o4")
    {
        200_000
    } else {
        128_000
    };
    let max_output_tokens = if is_small {
        2_048
    } else if clean_base.starts_with("claude-")
        || clean_base.starts_with("gemini-")
        || clean_base.starts_with("gpt-4")
        || clean_base.starts_with("o1")
        || clean_base.starts_with("o3")
        || clean_base.starts_with("o4")
        || clean_base.starts_with("deepseek-")
    {
        8_192
    } else {
        4_096
    };
    let supports_vision =
        input.vision || clean_base.starts_with("claude-") || clean_base.starts_with("gemini-");
    ProviderCapabilities {
        max_tools: if is_small { 8 } else { 64 },
        schema_complexity: if is_small {
            SchemaComplexity::Simple
        } else {
            SchemaComplexity::Standard
        },
        context_window,
        max_output_tokens,
        supports_vision,
        small_model_mode: is_small,
        ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
    }
    .with_reasoning_effort(input.reasoning_effort)
}

pub(super) fn anthropic(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let supports_anthropic_thinking = input.base_model.starts_with("claude-3-7")
        || input.base_model.starts_with("claude-sonnet-4")
        || input.base_model.starts_with("claude-opus-4")
        || input.base_model.starts_with("claude-haiku-4");
    ProviderCapabilities {
        protocol_family: ProtocolFamily::Anthropic,
        tool_dialect: ToolDialect::Anthropic,
        requires_tool_result_name: false,
        max_tools: 64,
        schema_complexity: SchemaComplexity::Full,
        context_window: 200_000,
        max_output_tokens: 8_192,
        rate_limit_class: RateLimitClass::Standard,
        supports_native_tools: true,
        supports_vision: true,
        small_model_mode: false,
        supports_reasoning_effort: false,
        supports_thinking_toggle: supports_anthropic_thinking,
        thinking_control_dialect: if supports_anthropic_thinking {
            ThinkingControlDialect::AnthropicThinking
        } else {
            ThinkingControlDialect::None
        },
    }
}

pub(super) fn groq(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    if input.base_model.starts_with("llama-3.1-8b") {
        return ProviderCapabilities {
            requires_tool_result_name: true,
            max_tools: 8,
            context_window: 131_072,
            max_output_tokens: 2_048,
            rate_limit_class: RateLimitClass::FreeFast,
            supports_vision: input.vision,
            small_model_mode: true,
            ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
        };
    }
    if input.base_model.starts_with("llama-3.3-70b") {
        return ProviderCapabilities {
            requires_tool_result_name: true,
            max_tools: 32,
            context_window: 131_072,
            max_output_tokens: 8_192,
            rate_limit_class: RateLimitClass::FreeFast,
            supports_vision: input.vision,
            ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
        };
    }
    if input.base_model.starts_with("gpt-oss-") {
        let is_120b = input.base_model.contains("120b");
        return ProviderCapabilities {
            requires_tool_result_name: true,
            max_output_tokens: if is_120b { 8_192 } else { 4_096 },
            context_window: 131_072,
            rate_limit_class: RateLimitClass::FreeFast,
            supports_vision: input.vision,
            supports_reasoning_effort: true,
            supports_thinking_toggle: true,
            thinking_control_dialect: ThinkingControlDialect::OpenAiReasoningEffort,
            ..ProviderCapabilities::openai_base(ToolDialect::GroqHarmony)
        };
    }
    let is_small = input.params_b.is_some_and(|b| b <= 14.0);
    let ctx = if input.base_model.starts_with("qwen") {
        131_072
    } else {
        32_768
    };
    ProviderCapabilities {
        requires_tool_result_name: true,
        max_tools: if is_small { 8 } else { 32 },
        context_window: ctx,
        max_output_tokens: if is_small { 2_048 } else { 4_096 },
        rate_limit_class: RateLimitClass::FreeFast,
        supports_vision: input.vision,
        small_model_mode: is_small,
        ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
    }
    .with_reasoning_effort(input.reasoning_effort)
}

pub(super) fn gemini(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    ProviderCapabilities {
        requires_tool_result_name: true,
        max_tools: 64,
        context_window: 1_000_000,
        max_output_tokens: 8_192,
        rate_limit_class: RateLimitClass::FreeStandard,
        supports_vision: true,
        ..ProviderCapabilities::openai_base(ToolDialect::GeminiOpenAi)
    }
    .with_reasoning_effort(input.reasoning_effort)
}

pub(super) fn matches_openai_family(input: &CapabilityInputs<'_>) -> bool {
    input.provider == "openai"
        || input
            .base_url
            .to_ascii_lowercase()
            .contains("api.openai.com")
        || input.base_model.starts_with("gpt-4o")
        || input.base_model.starts_with("gpt-4.1")
        || input.base_model.starts_with("gpt-5")
        || input.base_model.starts_with("o3")
        || input.base_model.starts_with("o4")
        || input.base_model.starts_with("o1")
}

pub(super) fn openai(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let context_window = if input.base_model.starts_with("gpt-4.1") {
        1_000_000
    } else if input.base_model.starts_with("o3")
        || input.base_model.starts_with("o4")
        || input.base_model.starts_with("o1")
        || input.base_model.starts_with("gpt-5")
    {
        200_000
    } else {
        128_000
    };
    ProviderCapabilities {
        max_tools: 128,
        schema_complexity: SchemaComplexity::Full,
        context_window,
        max_output_tokens: 8_192,
        supports_vision: input.vision
            || input.base_model.starts_with("gpt-4o")
            || input.base_model.starts_with("gpt-4.1")
            || input.base_model.starts_with("gpt-5"),
        ..ProviderCapabilities::openai_base(ToolDialect::OpenAi)
    }
    .with_reasoning_effort(input.reasoning_effort)
}

pub(super) fn matches_nvidia_endpoint(input: &CapabilityInputs<'_>) -> bool {
    input.provider == "nvidia" || input.base_url.to_ascii_lowercase().contains("nvidia.com")
}

pub(super) fn nvidia(input: &CapabilityInputs<'_>) -> ProviderCapabilities {
    let is_small = input.params_b.is_some_and(|b| b <= 14.0);
    let is_hybrid = is_hybrid_thinking_model(input.base_model);
    ProviderCapabilities {
        max_tools: if is_small { 8 } else { 32 },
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
