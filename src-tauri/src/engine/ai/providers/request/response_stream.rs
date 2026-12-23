use super::super::parse_provider_chat_response_with_usage;
use super::super::stream::{
    await_with_cancel, read_ollama_ndjson_response, read_sse_chat_response,
    read_sse_or_json_fallback, StreamIoCtx, StreamReadFailure,
};
use crate::engine::ai::{AiChatHttpResponse, AiTokenUsage, AiToolCall};

/// Why a successful HTTP exchange could not produce a reply.
pub(super) enum SuccessFailure {
    Cancelled,
    Retry { message: String, retryable: bool },
}

type StreamReadOutput = (String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>);

fn map_stream_result(
    res: Result<StreamReadOutput, StreamReadFailure>,
    model: &str,
) -> Result<AiChatHttpResponse, SuccessFailure> {
    match res {
        Ok((reply, tool_calls, usage)) => Ok(AiChatHttpResponse {
            reply,
            model: model.to_string(),
            tool_calls,
            usage,
        }),
        Err(StreamReadFailure::Cancelled) => Err(SuccessFailure::Cancelled),
        Err(StreamReadFailure::Timeout { message, retryable })
        | Err(StreamReadFailure::Transport { message, retryable }) => {
            Err(SuccessFailure::Retry { message, retryable })
        }
        Err(StreamReadFailure::Protocol { message }) => Err(SuccessFailure::Retry {
            message,
            retryable: false,
        }),
    }
}

/// Reads a successful provider response according to its content type:
/// SSE, Ollama NDJSON, SSE/JSON sniffing fallback, or a plain JSON body.
pub(super) async fn handle_success_response(
    resp: reqwest::Response,
    model: &str,
    is_anthropic: bool,
    is_ollama: bool,
    stream_requested: bool,
    io: &StreamIoCtx<'_>,
) -> Result<AiChatHttpResponse, SuccessFailure> {
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("text/event-stream") {
        return map_stream_result(read_sse_chat_response(resp, is_anthropic, io).await, model);
    } else if is_ollama
        && stream_requested
        && (content_type.contains("ndjson") || !content_type.contains("application/json"))
    {
        return map_stream_result(read_ollama_ndjson_response(resp, io).await, model);
    } else if !is_ollama
        && stream_requested
        && (content_type.is_empty() || content_type.contains("text/plain"))
    {
        return map_stream_result(
            read_sse_or_json_fallback(resp, is_anthropic, is_ollama, io).await,
            model,
        );
    }

    match await_with_cancel(
        tokio::time::timeout(
            io.timeout_policy.non_stream_body_timeout,
            resp.json::<serde_json::Value>(),
        ),
        io.cancel_flag,
        io.cancel_notify,
    )
    .await
    {
        Ok(Ok(Ok(parsed))) => {
            let (reply, tool_calls, usage) =
                parse_provider_chat_response_with_usage(&parsed, is_anthropic, is_ollama);
            Ok(AiChatHttpResponse {
                reply,
                model: model.to_string(),
                tool_calls,
                usage,
            })
        }
        Ok(Ok(Err(e))) => {
            let transient = e.is_timeout() || e.is_connect();
            Err(SuccessFailure::Retry {
                message: if e.is_timeout() {
                    format!(
                        "Timed out reading AI response body ({}s).",
                        io.timeout_policy.non_stream_body_timeout.as_secs()
                    )
                } else {
                    format!("Failed to parse AI response JSON: {}", e)
                },
                retryable: transient && !io.timeout_policy.is_local,
            })
        }
        Ok(Err(_elapsed)) => Err(SuccessFailure::Retry {
            message: format!(
                "Timed out reading AI response body ({}s).",
                io.timeout_policy.non_stream_body_timeout.as_secs()
            ),
            retryable: !io.timeout_policy.is_local,
        }),
        Err(_cancel) => Err(SuccessFailure::Cancelled),
    }
}
