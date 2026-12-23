mod ollama;
mod sse;
mod sse_reader;
mod think;
mod tool_calls;

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::Notify;

use super::response::parse_provider_chat_response_with_usage;
use super::{AiStreamDeltaEvent, AiTimeoutPolicy};
use crate::engine::ai::{AiTokenUsage, AiToolCall};

pub use think::ThinkTagStreamParser;

pub(crate) use ollama::read_ollama_ndjson_response;
pub(crate) use sse_reader::read_sse_chat_response;

#[derive(Debug)]
pub(crate) enum StreamReadFailure {
    Cancelled,
    Timeout { message: String, retryable: bool },
    Transport { message: String, retryable: bool },
    Protocol { message: String },
}

pub(crate) struct StreamIoCtx<'a> {
    pub(crate) app: Option<&'a tauri::AppHandle>,
    pub(crate) sink: Option<&'a StreamEventSink>,
    pub(crate) cancel_flag: &'a Option<Arc<AtomicBool>>,
    pub(crate) cancel_notify: &'a Option<Arc<Notify>>,
    pub(crate) timeout_policy: &'a AiTimeoutPolicy,
}

pub(crate) async fn read_next_stream_chunk(
    resp: &mut reqwest::Response,
    saw_token_activity: bool,
    has_emitted_output: bool,
    stream_deadline: tokio::time::Instant,
    io: &StreamIoCtx<'_>,
    stream_label: &str,
) -> Result<Option<impl AsRef<[u8]>>, StreamReadFailure> {
    let timeout_policy = io.timeout_policy;
    let cancel_flag = io.cancel_flag;
    let cancel_notify = io.cancel_notify;
    let now = tokio::time::Instant::now();
    let remaining_total = stream_deadline.saturating_duration_since(now);
    if remaining_total.is_zero() {
        return Err(StreamReadFailure::Timeout {
            message: format!(
                "Timed out after {}s waiting for {} stream to complete.",
                timeout_policy.total_request_ceiling.as_secs(),
                stream_label
            ),
            retryable: false,
        });
    }

    let (phase_budget, phase_desc) = if saw_token_activity {
        (
            timeout_policy.chunk_idle_timeout.min(remaining_total),
            "between stream chunks",
        )
    } else {
        (
            timeout_policy.first_chunk_timeout.min(remaining_total),
            "waiting for first response token (prompt processing)",
        )
    };

    let chunk_res = await_with_cancel(
        tokio::time::timeout(phase_budget, resp.chunk()),
        cancel_flag,
        cancel_notify,
    )
    .await
    .map_err(|_| StreamReadFailure::Cancelled)?;

    match chunk_res {
        Ok(Ok(chunk)) => Ok(chunk),
        Ok(Err(e)) => {
            if e.is_timeout() {
                Err(StreamReadFailure::Timeout {
                    message: format!(
                        "Timed out {} ({}s limit): {}",
                        phase_desc,
                        phase_budget.as_secs(),
                        e
                    ),
                    retryable: !timeout_policy.is_local && !has_emitted_output,
                })
            } else {
                let retryable = !has_emitted_output && (!timeout_policy.is_local || e.is_connect());
                let message = if has_emitted_output {
                    format!("{} stream interrupted mid-response: {}", stream_label, e)
                } else {
                    format!("Failed reading {} stream: {}", stream_label, e)
                };
                Err(StreamReadFailure::Transport { message, retryable })
            }
        }
        Err(_elapsed) => {
            let target = if timeout_policy.is_local {
                "local AI server"
            } else {
                "AI provider"
            };
            Err(StreamReadFailure::Timeout {
                message: format!(
                    "Timed out waiting for {} {} ({}s).",
                    target,
                    phase_desc,
                    phase_budget.as_secs()
                ),
                retryable: !timeout_policy.is_local && !has_emitted_output,
            })
        }
    }
}

pub(crate) async fn read_sse_or_json_fallback(
    mut resp: reqwest::Response,
    is_anthropic: bool,
    is_ollama: bool,
    io: &StreamIoCtx<'_>,
) -> Result<(String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>), StreamReadFailure> {
    let mut sniff_buf: Vec<u8> = Vec::new();
    let stream_deadline = tokio::time::Instant::now() + io.timeout_policy.total_request_ceiling;
    loop {
        let chunk = match read_next_stream_chunk(&mut resp, false, false, stream_deadline, io, "AI")
            .await
        {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(StreamReadFailure::Cancelled) => {
                drop(resp);
                return Err(StreamReadFailure::Cancelled);
            }
            Err(other) => return Err(other),
        };
        sniff_buf.extend_from_slice(chunk.as_ref());
        let trimmed_start = sniff_buf
            .iter()
            .position(|b| !b.is_ascii_whitespace())
            .map(|idx| &sniff_buf[idx..])
            .unwrap_or(&[]);
        if trimmed_start.is_empty() {
            continue;
        }
        if trimmed_start.starts_with(b"data:")
            || trimmed_start.starts_with(b"event:")
            || trimmed_start.starts_with(b":")
        {
            return sse_reader::read_sse_chat_response_with_initial(
                resp,
                sniff_buf,
                is_anthropic,
                io,
            )
            .await;
        }
        if trimmed_start.starts_with(b"{")
            || trimmed_start.starts_with(b"[")
            || trimmed_start.len() >= 6
        {
            break;
        }
    }

    while let Some(chunk) =
        match read_next_stream_chunk(&mut resp, true, false, stream_deadline, io, "AI").await {
            Ok(c) => c,
            Err(StreamReadFailure::Cancelled) => {
                drop(resp);
                return Err(StreamReadFailure::Cancelled);
            }
            Err(other) => return Err(other),
        }
    {
        sniff_buf.extend_from_slice(chunk.as_ref());
    }

    if sniff_buf.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(("No response received.".to_string(), None, None));
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&sniff_buf).map_err(|e| StreamReadFailure::Transport {
            message: format!("Failed to parse AI response JSON: {}", e),
            retryable: false,
        })?;
    Ok(parse_provider_chat_response_with_usage(
        &parsed,
        is_anthropic,
        is_ollama,
    ))
}

/// Callback sink receiving streamed deltas in addition to the Tauri event bus.
pub type StreamEventSink = dyn Fn(AiStreamDeltaEvent) + Send + Sync;

pub(super) fn emit_stream_event(
    app: Option<&tauri::AppHandle>,
    sink: Option<&StreamEventSink>,
    event: AiStreamDeltaEvent,
) {
    if let Some(cb) = sink {
        cb(event.clone());
    }
    if let Some(handle) = app {
        use tauri::Emitter;
        let _ = handle.emit("ai-stream-delta", event);
    }
}

pub(super) fn is_cancelled(cancel_flag: &Option<Arc<AtomicBool>>) -> bool {
    cancel_flag
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::SeqCst))
}

pub(super) async fn await_with_cancel<F, T>(
    fut: F,
    cancel_flag: &Option<Arc<AtomicBool>>,
    cancel_notify: &Option<Arc<Notify>>,
) -> Result<T, String>
where
    F: std::future::Future<Output = T>,
{
    if is_cancelled(cancel_flag) {
        return Err("Aborted by user.".to_string());
    }
    let Some(notify) = cancel_notify else {
        return Ok(fut.await);
    };
    let notified = notify.notified();
    tokio::pin!(notified);
    if is_cancelled(cancel_flag) {
        return Err("Aborted by user.".to_string());
    }
    tokio::select! {
        biased;
        _ = &mut notified => Err("Aborted by user.".to_string()),
        res = fut => {
            if is_cancelled(cancel_flag) {
                Err("Aborted by user.".to_string())
            } else {
                Ok(res)
            }
        }
    }
}
