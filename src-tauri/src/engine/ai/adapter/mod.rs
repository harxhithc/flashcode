mod capabilities;
mod detection;
mod schema;
mod types;
mod validation;

pub use capabilities::resolve_provider_capabilities;
pub use detection::{
    is_anthropic_endpoint, is_gemini_endpoint, is_groq_endpoint, is_hybrid_thinking_model,
    is_lmstudio_endpoint, is_ollama_endpoint, is_openai_reasoning_model, is_openrouter_endpoint,
    is_vllm_endpoint, model_supports_reasoning_effort,
};
pub use schema::adapt_tools_for_capabilities;
pub use types::{
    ProtocolFamily, ProviderCapabilities, RateLimitClass, SchemaComplexity, ThinkingControlDialect,
    ToolDialect,
};
pub use validation::validate_provider_payload;

const CORE_PRIORITY_TOOLS: [&str; 10] = [
    "read_file",
    "find_files",
    "find_symbol",
    "library_api",
    "apply_patch",
    "compile_active_sketch",
    "search_and_install_library",
    "get_compile_diagnostics",
    "library_migration",
    "propose_file_edit",
];
