use super::sse::SseState;
use super::{read_next_stream_chunk, StreamIoCtx, StreamReadFailure};
use crate::engine::ai::{AiTokenUsage, AiToolCall};

pub(super) async fn read_sse_chat_response_with_initial(
    mut resp: reqwest::Response,
    initial_buf: Vec<u8>,
    is_anthropic: bool,
    io: &StreamIoCtx<'_>,
) -> Result<(String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>), StreamReadFailure> {
    let mut state = SseState::new(is_anthropic, io.app, io.sink);
    state.emit_phase("prompt_processing", "", None, true, None, None);

    let mut raw_buf: Vec<u8> = initial_buf;
    let mut event_name = String::new();
    let mut data_lines: Vec<String> = Vec::new();
    let stream_deadline = tokio::time::Instant::now() + io.timeout_policy.total_request_ceiling;

    if !raw_buf.is_empty() {
        state.drain_lines(&mut raw_buf, &mut event_name, &mut data_lines);
    }

    loop {
        let chunk = match read_next_stream_chunk(
            &mut resp,
            state.saw_token_activity,
            !state.reply.is_empty() || !state.tool_calls_map.is_empty(),
            stream_deadline,
            io,
            "AI",
        )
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
        raw_buf.extend_from_slice(chunk.as_ref());
        state.drain_lines(&mut raw_buf, &mut event_name, &mut data_lines);
    }

    if !raw_buf.is_empty() {
        let line = String::from_utf8_lossy(&raw_buf);
        let line = line.trim_end_matches(['\r', '\n']);
        if let Some(d) = line.strip_prefix("data:") {
            data_lines.push(d.trim_start().to_string());
        }
    }
    if !data_lines.is_empty() {
        let payload = data_lines.join("\n");
        state.process_frame(&event_name, &payload);
    }

    let (tail_visible, tail_reasoning) = state.think_parser.finish();
    state.emit_visible_and_reasoning(&tail_visible, &tail_reasoning, false);

    let mut tool_calls = Vec::new();
    for (idx, partial) in state.tool_calls_map {
        let name = partial.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let id = if partial.id.trim().is_empty() {
            if is_anthropic {
                format!("tu_{}", idx)
            } else {
                format!("call_{}", idx)
            }
        } else {
            partial.id.trim().to_string()
        };
        let arguments = if let Some(val) = partial.args_value {
            val
        } else if partial.args_buf.trim().is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str::<serde_json::Value>(&partial.args_buf)
                .unwrap_or_else(|_| serde_json::json!({}))
        };
        tool_calls.push(AiToolCall {
            id,
            name,
            arguments,
            extra_content: partial.extra_content,
        });
    }

    let usage = if is_anthropic {
        state.anthropic_usage.to_usage()
    } else {
        state.openai_usage
    };

    if state.reply.is_empty() && tool_calls.is_empty() {
        if let Some(err) = state.stream_error {
            return Err(StreamReadFailure::Protocol {
                message: format!("Stream error: {}", err),
            });
        }
        return Ok(("No response received.".to_string(), None, usage));
    }

    Ok((
        state.reply,
        if tool_calls.is_empty() {
            None
        } else {
            Some(tool_calls)
        },
        usage,
    ))
}

pub(crate) async fn read_sse_chat_response(
    resp: reqwest::Response,
    is_anthropic: bool,
    io: &StreamIoCtx<'_>,
) -> Result<(String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>), StreamReadFailure> {
    read_sse_chat_response_with_initial(resp, Vec::new(), is_anthropic, io).await
}
