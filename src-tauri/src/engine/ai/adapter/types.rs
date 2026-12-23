use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtocolFamily {
    OpenAi,
    Anthropic,
    Ollama,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolDialect {
    OpenAi,
    Anthropic,
    GeminiOpenAi,
    GroqHarmony,
    Ollama,
    Vllm,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SchemaComplexity {
    Full,
    Standard,
    Simple,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RateLimitClass {
    FreeFast,
    FreeStandard,
    Standard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingControlDialect {
    OpenAiReasoningEffort,
    ChatTemplateEnableThinking,
    OllamaThinkFlag,
    AnthropicThinking,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub protocol_family: ProtocolFamily,
    pub tool_dialect: ToolDialect,
    pub requires_tool_result_name: bool,
    pub max_tools: usize,
    pub schema_complexity: SchemaComplexity,
    pub context_window: usize,
    pub max_output_tokens: usize,
    pub rate_limit_class: RateLimitClass,
    pub supports_native_tools: bool,
    pub supports_vision: bool,
    pub small_model_mode: bool,
    pub supports_reasoning_effort: bool,
    pub supports_thinking_toggle: bool,
    pub thinking_control_dialect: ThinkingControlDialect,
}

impl ProviderCapabilities {
    /// Baseline OpenAI-compatible profile. Family branches override the fields
    /// that differ instead of repeating the whole struct.
    pub(super) fn openai_base(tool_dialect: ToolDialect) -> Self {
        Self {
            protocol_family: ProtocolFamily::OpenAi,
            tool_dialect,
            requires_tool_result_name: false,
            max_tools: 32,
            schema_complexity: SchemaComplexity::Standard,
            context_window: 32_768,
            max_output_tokens: 4_096,
            rate_limit_class: RateLimitClass::Standard,
            supports_native_tools: true,
            supports_vision: false,
            small_model_mode: false,
            supports_reasoning_effort: false,
            supports_thinking_toggle: false,
            thinking_control_dialect: ThinkingControlDialect::None,
        }
    }

    pub(super) fn with_reasoning_effort(mut self, enabled: bool) -> Self {
        self.supports_reasoning_effort = enabled;
        self.supports_thinking_toggle = enabled;
        self.thinking_control_dialect = if enabled {
            ThinkingControlDialect::OpenAiReasoningEffort
        } else {
            ThinkingControlDialect::None
        };
        self
    }
}
