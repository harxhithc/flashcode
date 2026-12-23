//! Provider-agnostic AI chat transport.
//!
//! This module owns request policy, endpoint/quirks handling, local model
//! introspection, payload serialization per protocol, response parsing,
//! streaming, request orchestration, and the models API. Submodules are
//! intentionally small and the public surface below preserves the original
//! single-file API.

mod endpoints;
mod local_models;
mod local_slots;
mod models_api;
mod payload;
mod quirks;
mod request;
mod response;
mod retry;
mod stream;
mod tokens;
mod transcript;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRetryStatusEvent {
    pub attempt: usize,
    pub max_retries: usize,
    pub delay_ms: u64,
    pub reason: String,
    pub provider_id: String,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_code: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamDeltaEvent {
    pub delta: String,
    pub is_tool_call: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    pub turn_start: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_delta: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
}

pub use endpoints::{is_lmstudio_provider, is_local_ai_provider};
pub use local_models::{
    invalidate_local_model_cache, parse_lmstudio_loaded_model, resolve_local_model_profile_cached,
    LocalModelSnapshot,
};
pub use local_slots::{
    acquire_local_slot_with_cancel, local_slot_coordinator, LocalSlotCoordinator,
};
pub use models_api::{list_models, parse_listed_models_payload, test_connection};
pub use payload::serialize_provider_chat_payload;
pub use quirks::{
    apply_quirks_to_body, clear_provider_quirks_cache, get_endpoint_quirks, record_endpoint_quirks,
    EndpointQuirks,
};
pub use request::{
    chat_completion_with_cancel, chat_completion_with_cancel_and_policy,
    chat_completion_with_cancel_and_policy_with_sink, chat_completion_with_client,
};
pub(crate) use response::parse_provider_chat_response_with_usage;
pub use response::{
    extract_provider_error_summary, is_harmony_protocol_error, is_tool_use_validation_error,
    parse_provider_chat_response,
};
pub use retry::{
    compute_retry_delay_ms, is_hard_quota_exhausted_error, is_request_too_large_error,
    is_retryable_http_status, parse_retry_after_ms, request_timeout_for_body,
    resolve_ai_timeout_policy, AiTimeoutPolicy, MAX_AI_RETRIES,
};
pub use stream::{StreamEventSink, ThinkTagStreamParser};
pub use tokens::{
    body_max_tokens, estimate_prompt_tokens_from_body, estimate_request_tokens_from_body,
    fit_request_to_rate_limit, shrink_request_for_token_limit,
};
pub use transcript::sanitize_agent_transcript;
