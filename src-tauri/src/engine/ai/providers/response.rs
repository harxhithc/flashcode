use super::payload::parse_openai_tool_extra_content;
use crate::engine::ai::{AiTokenUsage, AiToolCall};

pub(super) fn parse_openai_usage(parsed: &serde_json::Value) -> Option<AiTokenUsage> {
    let usage = parsed.get("usage")?.as_object()?;
    let prompt = usage.get("prompt_tokens").and_then(|v| v.as_u64());
    let completion = usage.get("completion_tokens").and_then(|v| v.as_u64());
    let total = usage.get("total_tokens").and_then(|v| v.as_u64());
    if prompt.is_none() && completion.is_none() && total.is_none() {
        return None;
    }
    let prompt_tokens = prompt.unwrap_or(0);
    let completion_tokens = completion.unwrap_or(0);
    let total_tokens = total.unwrap_or_else(|| prompt_tokens.saturating_add(completion_tokens));
    let cached_tokens = usage
        .get("prompt_tokens_details")
        .and_then(|d| d.get("cached_tokens"))
        .and_then(|v| v.as_u64())
        .or_else(|| usage.get("cached_tokens").and_then(|v| v.as_u64()));
    Some(AiTokenUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cached_tokens,
        cache_creation_tokens: None,
    })
}

pub(super) fn build_anthropic_usage(
    input: Option<u64>,
    output: Option<u64>,
    cache_read: Option<u64>,
    cache_creation: Option<u64>,
) -> AiTokenUsage {
    let prompt_tokens = input
        .unwrap_or(0)
        .saturating_add(cache_read.unwrap_or(0))
        .saturating_add(cache_creation.unwrap_or(0));
    let completion_tokens = output.unwrap_or(0);
    AiTokenUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens: prompt_tokens.saturating_add(completion_tokens),
        cached_tokens: cache_read,
        cache_creation_tokens: cache_creation,
    }
}

pub(super) fn parse_anthropic_usage(parsed: &serde_json::Value) -> Option<AiTokenUsage> {
    let usage = parsed.get("usage")?.as_object()?;
    let input = usage.get("input_tokens").and_then(|v| v.as_u64());
    let output = usage.get("output_tokens").and_then(|v| v.as_u64());
    let cache_read = usage
        .get("cache_read_input_tokens")
        .and_then(|v| v.as_u64());
    let cache_creation = usage
        .get("cache_creation_input_tokens")
        .and_then(|v| v.as_u64());
    if input.is_none() && output.is_none() && cache_read.is_none() && cache_creation.is_none() {
        return None;
    }
    Some(build_anthropic_usage(
        input,
        output,
        cache_read,
        cache_creation,
    ))
}

pub(super) fn parse_tool_call_args(raw_args: &serde_json::Value) -> serde_json::Value {
    if let Some(s) = raw_args.as_str() {
        serde_json::from_str::<serde_json::Value>(s).unwrap_or_else(|_| serde_json::json!({}))
    } else if raw_args.is_object() {
        raw_args.clone()
    } else {
        serde_json::json!({})
    }
}

pub(super) fn parse_function_tool_call(
    tc: &serde_json::Value,
    idx: usize,
    id_prefix: &str,
    extra_content: Option<serde_json::Value>,
) -> Option<AiToolCall> {
    let name = tc["function"]["name"].as_str().unwrap_or("");
    if name.is_empty() {
        return None;
    }
    let id = tc["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}_{}", id_prefix, idx));
    Some(AiToolCall {
        id,
        name: name.to_string(),
        arguments: parse_tool_call_args(&tc["function"]["arguments"]),
        extra_content,
    })
}

pub(super) fn parse_ollama_usage(parsed: &serde_json::Value) -> Option<AiTokenUsage> {
    let prompt = parsed.get("prompt_eval_count").and_then(|v| v.as_u64());
    let completion = parsed.get("eval_count").and_then(|v| v.as_u64());
    if prompt.is_none() && completion.is_none() {
        return None;
    }
    let prompt_tokens = prompt.unwrap_or(0);
    let completion_tokens = completion.unwrap_or(0);
    Some(AiTokenUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens: prompt_tokens.saturating_add(completion_tokens),
        cached_tokens: None,
        cache_creation_tokens: None,
    })
}

pub fn parse_provider_chat_response(
    parsed: &serde_json::Value,
    is_anthropic: bool,
    is_ollama: bool,
) -> (String, Option<Vec<AiToolCall>>) {
    let (reply, calls, _) =
        parse_provider_chat_response_with_usage(parsed, is_anthropic, is_ollama);
    (reply, calls)
}

pub(crate) fn parse_provider_chat_response_with_usage(
    parsed: &serde_json::Value,
    is_anthropic: bool,
    is_ollama: bool,
) -> (String, Option<Vec<AiToolCall>>, Option<AiTokenUsage>) {
    if is_anthropic {
        let mut text_parts = Vec::new();
        let mut tool_calls = Vec::new();
        if let Some(blocks) = parsed.get("content").and_then(|v| v.as_array()) {
            for block in blocks {
                match block.get("type").and_then(|t| t.as_str()) {
                    Some("text") => {
                        if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                            if !t.is_empty() {
                                text_parts.push(t.to_string());
                            }
                        }
                    }
                    Some("tool_use") => {
                        let id = block
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("tu_{}", tool_calls.len()));
                        let name = block
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let arguments = block
                            .get("input")
                            .cloned()
                            .unwrap_or_else(|| serde_json::json!({}));
                        if !name.is_empty() {
                            tool_calls.push(AiToolCall {
                                id,
                                name,
                                arguments,
                                extra_content: None,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        let reply = if text_parts.is_empty() && tool_calls.is_empty() {
            "No response received.".to_string()
        } else {
            text_parts.join("\n")
        };
        let calls = if tool_calls.is_empty() {
            None
        } else {
            Some(tool_calls)
        };
        return (reply, calls, parse_anthropic_usage(parsed));
    }

    if is_ollama {
        let reply = parsed["message"]["content"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let mut tool_calls = Vec::new();
        if let Some(arr) = parsed["message"]["tool_calls"].as_array() {
            for (idx, tc) in arr.iter().enumerate() {
                if let Some(call) = parse_function_tool_call(tc, idx, "ollama_call", None) {
                    tool_calls.push(call);
                }
            }
        }
        let final_reply = if reply.is_empty() && tool_calls.is_empty() {
            "No response received.".to_string()
        } else {
            reply
        };
        return (
            final_reply,
            if tool_calls.is_empty() {
                None
            } else {
                Some(tool_calls)
            },
            parse_ollama_usage(parsed),
        );
    }

    let message = &parsed["choices"][0]["message"];
    let reply = message["content"].as_str().unwrap_or("").to_string();
    let mut tool_calls = Vec::new();
    if let Some(arr) = message["tool_calls"].as_array() {
        for (idx, tc) in arr.iter().enumerate() {
            if let Some(call) =
                parse_function_tool_call(tc, idx, "call", parse_openai_tool_extra_content(tc))
            {
                tool_calls.push(call);
            }
        }
    }
    let final_reply = if reply.is_empty() && tool_calls.is_empty() {
        "No response received.".to_string()
    } else {
        reply
    };
    (
        final_reply,
        if tool_calls.is_empty() {
            None
        } else {
            Some(tool_calls)
        },
        parse_openai_usage(parsed),
    )
}

pub fn extract_provider_error_summary(
    status_code: u16,
    raw_body: &str,
) -> (String, Option<String>) {
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(raw_body) {
        let root = parsed
            .as_array()
            .and_then(|arr| arr.first())
            .unwrap_or(&parsed);
        let code = root["error"]["code"]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(msg) = root["error"]["message"]
            .as_str()
            .or_else(|| root["message"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return (format!("HTTP {}: {}", status_code, msg), code);
        }
    }
    let preview: String = raw_body.trim().chars().take(240).collect();
    (format!("HTTP {}: {}", status_code, preview), None)
}

pub fn is_tool_use_validation_error(
    status_code: u16,
    err_code: Option<&str>,
    raw_body: &str,
) -> bool {
    if status_code != 400 {
        return false;
    }
    if err_code.is_some_and(|c| c.eq_ignore_ascii_case("tool_use_failed")) {
        return true;
    }
    let lower = raw_body.to_ascii_lowercase();
    lower.contains("tool_use_failed")
        || lower.contains("tool call validation failed")
        || lower.contains("failed to call a function")
}

pub fn is_harmony_protocol_error(status_code: u16, raw_body: &str) -> bool {
    if status_code != 400 {
        return false;
    }
    let lower = raw_body.to_ascii_lowercase();
    lower.contains("harmonyerror")
        || lower.contains("encodingerror")
        || lower.contains("tools should have a name")
        || lower.contains("message=render failed")
}
