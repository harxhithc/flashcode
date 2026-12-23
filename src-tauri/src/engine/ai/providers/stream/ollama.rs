use super::super::response::{parse_function_tool_call, parse_ollama_usage};
use super::super::AiStreamDeltaEvent;
use super::{emit_stream_event, read_next_stream_chunk, StreamIoCtx, StreamReadFailure};
use crate::engine::ai::{AiTokenUsage, AiToolCall};

fn emit_ollama_delta(
    app: Option<&tauri::AppHandle>,
    delta: &str,
    is_tool_call: bool,
    tool_name: Option<&str>,
    turn_start: bool,
) {
    emit_stream_event(
        app,
        None,
        AiStreamDeltaEvent {
            delta: delta.to_string(),
            is_tool_call,
            tool_name: tool_name.map(ToString::to_string),
            turn_start,
            phase: None,
            reasoning_delta: None,
            token_count: None,
            elapsed_ms: None,
        },
    );
}

fn process_ollama_ndjson_line(
    line: &str,
    app: Option<&tauri::AppHandle>,
    reply: &mut String,
    tool_calls: &mut Vec<AiToolCall>,
    usage: &mut Option<AiTokenUsage>,
    saw_token_activity: &mut bool,
) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return;
    };
    if let Some(u) = parse_ollama_usage(&parsed) {
        *usage = Some(u);
    }
    if let Some(content) = parsed["message"]["content"].as_str() {
        if !content.is_empty() {
            *saw_token_activity = true;
            reply.push_str(content);
            emit_ollama_delta(app, content, false, None, false);
        }
    }
    if let Some(arr) = parsed["message"]["tool_calls"].as_array() {
        for (idx, tc) in arr.iter().enumerate() {
            if let Some(call) = parse_function_tool_call(tc, idx, "ollama_call", None) {
                *saw_token_activity = true;
                emit_ollama_delta(app, "", true, Some(&call.name), false);
                tool_calls.push(call);
            }
        }
    }
}

pub(crate) async fn read_ollama_ndjson_response(
    mut resp: reqwest::Response,
    io: &StreamIoCtx<'_>,
) -> Result<(String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>), StreamReadFailure> {
    emit_ollama_delta(io.app, "", false, None, true);
    let mut raw_buf: Vec<u8> = Vec::new();
    let mut reply = String::new();
    let mut tool_calls = Vec::new();
    let mut usage: Option<AiTokenUsage> = None;
    let mut saw_token_activity = false;
    let stream_deadline = tokio::time::Instant::now() + io.timeout_policy.total_request_ceiling;

    while let Some(chunk) = read_next_stream_chunk(
        &mut resp,
        saw_token_activity,
        !reply.is_empty() || !tool_calls.is_empty(),
        stream_deadline,
        io,
        "Ollama",
    )
    .await?
    {
        raw_buf.extend_from_slice(chunk.as_ref());
        while let Some(nl_pos) = raw_buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = raw_buf.drain(..=nl_pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            process_ollama_ndjson_line(
                &line,
                io.app,
                &mut reply,
                &mut tool_calls,
                &mut usage,
                &mut saw_token_activity,
            );
        }
    }
    if !raw_buf.is_empty() {
        let line = String::from_utf8_lossy(&raw_buf);
        process_ollama_ndjson_line(
            &line,
            io.app,
            &mut reply,
            &mut tool_calls,
            &mut usage,
            &mut saw_token_activity,
        );
    }

    if reply.is_empty() && tool_calls.is_empty() {
        return Ok(("No response received.".to_string(), None, usage));
    }
    Ok((
        reply,
        if tool_calls.is_empty() {
            None
        } else {
            Some(tool_calls)
        },
        usage,
    ))
}
