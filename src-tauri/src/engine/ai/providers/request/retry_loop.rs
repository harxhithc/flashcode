use crate::engine::http::load_policy_async;
use crate::engine::policy::validate_ai_endpoint_against_policy;

use super::super::endpoints::{is_anthropic_provider, is_ollama_native_vision};
use super::super::quirks::{detect_rejected_quirk_fields, MAX_QUIRK_DOWNGRADE_PASSES};
use super::super::retry::MAX_TOKEN_SHRINK_RETRIES;
use super::super::stream::{await_with_cancel, is_cancelled, StreamEventSink, StreamIoCtx};
use super::super::transcript::flatten_tool_history_to_text;
use super::super::{
    acquire_local_slot_with_cancel, apply_quirks_to_body, extract_provider_error_summary,
    fit_request_to_rate_limit, get_endpoint_quirks, invalidate_local_model_cache,
    is_hard_quota_exhausted_error, is_harmony_protocol_error, is_lmstudio_provider,
    is_local_ai_provider, is_request_too_large_error, is_retryable_http_status,
    is_tool_use_validation_error, parse_retry_after_ms, record_endpoint_quirks,
    resolve_ai_timeout_policy, resolve_local_model_profile_cached, sanitize_agent_transcript,
    serialize_provider_chat_payload, shrink_request_for_token_limit, AiTimeoutPolicy,
    MAX_AI_RETRIES,
};
use super::response_stream::{handle_success_response, SuccessFailure};
use super::{
    apply_provider_auth_and_headers, classify_local_http_error, emit_retry_and_wait,
    resolve_keys_for_provider,
};
use crate::engine::ai::adapter::{
    resolve_provider_capabilities, validate_provider_payload, ProviderCapabilities,
};
use crate::engine::ai::{AiChatHttpRequest, AiChatHttpResponse, AiChatMessage};

fn rebuild_and_validate_body(
    req: &AiChatHttpRequest,
    caps: &ProviderCapabilities,
) -> Result<serde_json::Value, String> {
    let (_, mut next_body) = serialize_provider_chat_payload(req);
    let quirks = get_endpoint_quirks(&req.provider_id, &req.base_url, &req.model);
    apply_quirks_to_body(&mut next_body, &quirks);
    validate_provider_payload(req, caps, &next_body)?;
    Ok(next_body)
}

pub async fn chat_completion_with_cancel_and_policy_with_sink(
    req: AiChatHttpRequest,
    app: Option<&tauri::AppHandle>,
    sink: Option<&StreamEventSink>,
    client: &reqwest::Client,
    cancel_flag: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    cancel_notify: Option<std::sync::Arc<tokio::sync::Notify>>,
    timeout_override: Option<AiTimeoutPolicy>,
) -> Result<AiChatHttpResponse, String> {
    if is_cancelled(&cancel_flag) {
        return Err("Aborted by user.".to_string());
    }
    let mut active_req = req;
    if is_lmstudio_provider(&active_req.provider_id, &active_req.base_url)
        && (active_req.model.trim().is_empty()
            || active_req.model.trim().eq_ignore_ascii_case("local-model"))
    {
        let (snap, _) = resolve_local_model_profile_cached(
            client,
            &active_req.provider_id,
            &active_req.base_url,
            active_req.api_key.as_deref(),
        )
        .await;
        if let Some(loaded_model) = snap.resolved_model {
            active_req.model = loaded_model;
        } else if active_req.model.trim().is_empty() {
            active_req.model = "local-model".to_string();
        }
    }
    sanitize_agent_transcript(&mut active_req.messages);
    let caps = resolve_provider_capabilities(
        &active_req.provider_id,
        &active_req.base_url,
        &active_req.model,
    );
    let is_anthropic = is_anthropic_provider(&active_req.provider_id, &active_req.base_url);
    let is_ollama = is_ollama_native_vision(
        &active_req.provider_id,
        &active_req.base_url,
        &active_req.messages,
    );
    let (chat_url, mut body) = serialize_provider_chat_payload(&active_req);
    if fit_request_to_rate_limit(&mut active_req, &caps) {
        let (_, fitted_body) = serialize_provider_chat_payload(&active_req);
        body = fitted_body;
    }
    let initial_quirks = get_endpoint_quirks(
        &active_req.provider_id,
        &active_req.base_url,
        &active_req.model,
    );
    apply_quirks_to_body(&mut body, &initial_quirks);

    validate_provider_payload(&active_req, &caps, &body)?;
    let policy = load_policy_async().await;
    validate_ai_endpoint_against_policy(&chat_url, &policy)?;

    let is_local = is_local_ai_provider(&active_req.provider_id, &active_req.base_url);
    let _slot_permit = if is_local {
        Some(
            acquire_local_slot_with_cancel(
                &active_req.base_url,
                app,
                sink,
                &cancel_flag,
                &cancel_notify,
            )
            .await?,
        )
    } else {
        None
    };

    let keys = resolve_keys_for_provider(&active_req.provider_id, active_req.api_key.clone()).await;

    let mut key_idx = 0usize;
    let mut last_err: String;
    let mut tool_schema_retries: usize = 0;
    let mut harmony_retries: usize = 0;
    let mut token_limit_retries: usize = 0;
    let mut quirk_retries: usize = 0;
    let mut attempt: usize = 0;

    loop {
        if is_cancelled(&cancel_flag) {
            return Err("Aborted by user.".to_string());
        }
        let timeout_policy = timeout_override.unwrap_or_else(|| {
            resolve_ai_timeout_policy(&active_req.provider_id, &active_req.base_url, &body)
        });
        let io = StreamIoCtx {
            app,
            sink,
            cancel_flag: &cancel_flag,
            cancel_notify: &cancel_notify,
            timeout_policy: &timeout_policy,
        };
        let active_key = keys.get(key_idx % keys.len().max(1)).map(String::as_str);

        let builder = apply_provider_auth_and_headers(
            client
                .post(&chat_url)
                .timeout(timeout_policy.total_request_ceiling)
                .header("Content-Type", "application/json"),
            &active_req.provider_id,
            &active_req.base_url,
            active_key,
            active_req.provider_headers.as_ref(),
        );

        let mut retry_status: Option<u16> = None;
        let mut retry_after_ms: Option<u64> = None;
        let mut immediate_retry = false;
        let mut quirk_downgraded = false;

        let should_retry = match await_with_cancel(
            tokio::time::timeout(timeout_policy.headers_timeout, builder.json(&body).send()),
            &cancel_flag,
            &cancel_notify,
        )
        .await?
        {
            Ok(Ok(resp)) => {
                let status = resp.status();
                if status.is_success() {
                    match handle_success_response(
                        resp,
                        &active_req.model,
                        is_anthropic,
                        is_ollama,
                        active_req.stream == Some(true),
                        &io,
                    )
                    .await
                    {
                        Ok(response) => return Ok(response),
                        Err(SuccessFailure::Cancelled) => {
                            return Err("Aborted by user.".to_string());
                        }
                        Err(SuccessFailure::Retry { message, retryable }) => {
                            last_err = message;
                            retryable
                        }
                    }
                } else {
                    let code = status.as_u16();
                    let header_hint = resp
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string);
                    retry_after_ms = parse_retry_after_ms(header_hint.as_deref());
                    let text = await_with_cancel(resp.text(), &cancel_flag, &cancel_notify)
                        .await?
                        .unwrap_or_default();
                    let (summary, err_code) = extract_provider_error_summary(code, &text);
                    last_err = summary;
                    retry_status = Some(code);

                    if timeout_policy.is_local {
                        if let Some((invalidate, friendly_msg)) = classify_local_http_error(
                            &active_req.provider_id,
                            &active_req.base_url,
                            &active_req.model,
                            code,
                            &text,
                            &last_err,
                        ) {
                            if invalidate {
                                invalidate_local_model_cache(Some(&active_req.base_url));
                            }
                            return Err(friendly_msg);
                        }
                    }

                    if let Some(detected_quirks) = detect_rejected_quirk_fields(code, &text, &body)
                    {
                        if quirk_retries < MAX_QUIRK_DOWNGRADE_PASSES {
                            record_endpoint_quirks(
                                &active_req.provider_id,
                                &active_req.base_url,
                                &active_req.model,
                                |q| q.merge_from(&detected_quirks),
                            );
                            if apply_quirks_to_body(&mut body, &detected_quirks) {
                                quirk_retries += 1;
                                quirk_downgraded = true;
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    } else if is_request_too_large_error(code, &text) {
                        if token_limit_retries < MAX_TOKEN_SHRINK_RETRIES
                            && shrink_request_for_token_limit(&mut active_req)
                        {
                            token_limit_retries += 1;
                            fit_request_to_rate_limit(&mut active_req, &caps);
                            body = rebuild_and_validate_body(&active_req, &caps)?;
                            immediate_retry = true;
                            true
                        } else {
                            false
                        }
                    } else if is_harmony_protocol_error(code, &text) && harmony_retries < 2 {
                        harmony_retries += 1;
                        let repaired = sanitize_agent_transcript(&mut active_req.messages);
                        if harmony_retries >= 2 || !repaired {
                            active_req.enable_tools = Some(false);
                            flatten_tool_history_to_text(&mut active_req.messages);
                            active_req.messages.push(AiChatMessage {
                            role: "user".to_string(),
                            content: "Native tool serialization hit a provider protocol error. Continue by either emitting one `<flash_action type=\"...\" ... />` directive or answering directly in plain text/markdown.".to_string(),
                            images: None,
                            tool_calls: None,
                            tool_call_id: None,
                            tool_name: None,
                        });
                        }
                        body = rebuild_and_validate_body(&active_req, &caps)?;
                        immediate_retry = true;
                        true
                    } else if active_req.enable_tools.unwrap_or(false)
                        && is_tool_use_validation_error(code, err_code.as_deref(), &text)
                        && tool_schema_retries < 2
                    {
                        tool_schema_retries += 1;
                        if tool_schema_retries == 1 {
                            // First recovery: instruct model with exact schema validation error and retry with tools
                            active_req.messages.push(AiChatMessage {
                            role: "user".to_string(),
                            content: format!(
                                "Your previous tool call failed JSON schema validation ({}). Retry calling the tool now and make sure ALL required parameters (such as \"path\") are included as valid non-empty strings.",
                                last_err
                            ),
                            images: None,
                            tool_calls: None,
                            tool_call_id: None,
                            tool_name: None,
                        });
                        } else {
                            // Second recovery: disable native tools and let the model answer directly in text/markdown
                            active_req.enable_tools = Some(false);
                            active_req.messages.push(AiChatMessage {
                            role: "user".to_string(),
                            content: "Tool calling failed on this provider turn. Provide a clear explanation of the error and the exact C++ fix directly in your reply without calling tools.".to_string(),
                            images: None,
                            tool_calls: None,
                            tool_call_id: None,
                            tool_name: None,
                        });
                        }
                        body = rebuild_and_validate_body(&active_req, &caps)?;
                        immediate_retry = true;
                        true
                    } else if code == 429 && is_hard_quota_exhausted_error(code, &text) {
                        // Rotate to another configured key if available; otherwise fail fast
                        // instead of burning ~13.5s on doomed backoff retries.
                        if keys.len() > 1 && key_idx + 1 < keys.len() {
                            key_idx += 1;
                            immediate_retry = true;
                            true
                        } else {
                            false
                        }
                    } else {
                        if code == 429 && keys.len() > 1 {
                            key_idx = key_idx.wrapping_add(1);
                        }
                        is_retryable_http_status(code)
                    }
                }
            }
            Ok(Err(e)) => {
                if timeout_policy.is_local && e.is_connect() {
                    let msg = if is_lmstudio_provider(&active_req.provider_id, &active_req.base_url)
                    {
                        format!(
                            "Cannot reach LM Studio on {}. Start the Local Server in LM Studio (Developer / Model Server tab). ({})",
                            active_req.base_url, e
                        )
                    } else {
                        format!(
                            "Cannot reach local AI server on {}. Ensure the local server is running. ({})",
                            active_req.base_url, e
                        )
                    };
                    return Err(msg);
                }
                let transient = e.is_connect() || (!timeout_policy.is_local && e.is_timeout());
                last_err = if e.is_timeout() {
                    "Request timed out waiting for AI provider.".to_string()
                } else {
                    format!("AI request failed: {}", e)
                };
                transient
            }
            Err(_elapsed) => {
                let target = if timeout_policy.is_local {
                    "local AI server"
                } else {
                    "AI provider"
                };
                last_err = format!(
                    "Timed out waiting for {} response headers ({}s).",
                    target,
                    timeout_policy.headers_timeout.as_secs()
                );
                !timeout_policy.is_local
            }
        };

        if quirk_downgraded {
            continue;
        }

        if !should_retry || attempt >= MAX_AI_RETRIES {
            return Err(last_err);
        }

        if is_cancelled(&cancel_flag) {
            return Err("Aborted by user.".to_string());
        }

        if immediate_retry {
            attempt += 1;
            continue;
        }

        emit_retry_and_wait(
            &io,
            attempt,
            retry_status,
            retry_after_ms,
            &active_req.provider_id,
            &active_req.model,
        )
        .await?;
        attempt += 1;
    }
}
