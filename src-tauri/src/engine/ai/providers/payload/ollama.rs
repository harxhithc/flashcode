use super::super::endpoints::{build_ollama_chat_endpoint, strip_data_uri_prefix};
use super::super::transcript::build_tool_call_name_map;
use super::PayloadContext;
use crate::engine::ai::adapter::adapt_tools_for_capabilities;
use crate::engine::ai::AiChatHttpRequest;

pub(super) fn serialize(
    req: &AiChatHttpRequest,
    ctx: &PayloadContext,
) -> (String, serde_json::Value) {
    let caps = &ctx.caps;
    let temp = ctx.temp;
    let max_tokens = ctx.max_tokens;
    let enable_tools = ctx.enable_tools;
    let normalized_thinking_mode = &ctx.thinking_mode;
    let normalized_reasoning_effort = &ctx.reasoning_effort;
    let is_hybrid_model = ctx.is_hybrid_model;

    let global_tool_names = build_tool_call_name_map(&req.messages);
    let msgs: Vec<serde_json::Value> = req
        .messages
        .iter()
        .map(|msg| {
            if msg.role == "tool" {
                let call_id = msg.tool_call_id.as_deref().unwrap_or("").trim();
                let tool_name = msg
                    .tool_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        if call_id.is_empty() {
                            None
                        } else {
                            global_tool_names.get(call_id).cloned()
                        }
                    });
                let mut obj = serde_json::json!({
                    "role": "tool",
                    "content": msg.content,
                });
                if let Some(name) = tool_name {
                    obj["tool_name"] = serde_json::Value::String(name);
                }
                return obj;
            }
            if msg.role == "assistant" {
                if let Some(tcs) = msg.tool_calls.as_ref().filter(|v| !v.is_empty()) {
                    let formatted_tcs: Vec<serde_json::Value> = tcs
                        .iter()
                        .map(|tc| {
                            let args_obj = if tc.arguments.is_object() {
                                tc.arguments.clone()
                            } else {
                                serde_json::json!({})
                            };
                            serde_json::json!({
                                "function": {
                                    "name": tc.name,
                                    "arguments": args_obj,
                                }
                            })
                        })
                        .collect();
                    return serde_json::json!({
                        "role": "assistant",
                        "content": msg.content,
                        "tool_calls": formatted_tcs,
                    });
                }
            }
            let imgs: Vec<&str> = msg
                .images
                .as_ref()
                .into_iter()
                .flatten()
                .map(|img| strip_data_uri_prefix(&img.data_uri))
                .collect();
            if imgs.is_empty() {
                serde_json::json!({ "role": msg.role, "content": msg.content })
            } else {
                serde_json::json!({ "role": msg.role, "content": msg.content, "images": imgs })
            }
        })
        .collect();
    let mut body = serde_json::json!({
        "model": req.model,
        "messages": msgs,
        "stream": req.stream.unwrap_or(false),
        "options": { "temperature": temp, "num_predict": max_tokens },
    });
    if is_hybrid_model {
        let disable_think = normalized_thinking_mode.as_deref() == Some("off")
            || (normalized_thinking_mode
                .as_deref()
                .is_none_or(|m| m == "auto")
                && matches!(
                    normalized_reasoning_effort.as_deref(),
                    Some("none") | Some("minimal")
                ));
        if disable_think {
            body["think"] = serde_json::json!(false);
        } else if matches!(
            normalized_thinking_mode.as_deref(),
            Some("low") | Some("medium") | Some("high")
        ) {
            body["think"] = serde_json::json!(true);
        }
    }
    if enable_tools {
        let tools = adapt_tools_for_capabilities(
            crate::extensions::provider().openai_tools_schema_for(req.allowed_tools.as_deref()),
            caps,
        );
        if !tools.is_empty() {
            body["tools"] = serde_json::Value::Array(tools);
        }
    }
    (build_ollama_chat_endpoint(&req.base_url), body)
}
