use super::super::endpoints::{build_anthropic_endpoint, strip_data_uri_prefix};
use super::super::transcript::push_anthropic_user_blocks;
use super::PayloadContext;
use crate::engine::ai::adapter::{self, adapt_tools_for_capabilities};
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

    let mut system_parts = Vec::new();
    let mut msgs: Vec<serde_json::Value> = Vec::new();
    for msg in &req.messages {
        if msg.role == "system" {
            system_parts.push(msg.content.as_str());
            continue;
        }
        if msg.role == "tool" {
            push_anthropic_user_blocks(
                &mut msgs,
                vec![serde_json::json!({
                    "type": "tool_result",
                    "tool_use_id": msg.tool_call_id.clone().unwrap_or_default(),
                    "content": msg.content,
                })],
            );
            continue;
        }
        if msg.role == "assistant" {
            if msgs.is_empty() {
                msgs.push(serde_json::json!({ "role": "user", "content": "Continue." }));
            }
            if let Some(tcs) = msg.tool_calls.as_ref().filter(|v| !v.is_empty()) {
                let mut blocks = Vec::new();
                if !msg.content.trim().is_empty() {
                    blocks.push(serde_json::json!({ "type": "text", "text": msg.content }));
                }
                for tc in tcs {
                    let input = if tc.arguments.is_object() {
                        tc.arguments.clone()
                    } else {
                        serde_json::json!({})
                    };
                    blocks.push(serde_json::json!({
                        "type": "tool_use",
                        "id": tc.id,
                        "name": tc.name,
                        "input": input,
                    }));
                }
                msgs.push(serde_json::json!({ "role": "assistant", "content": blocks }));
                continue;
            }
            msgs.push(serde_json::json!({ "role": "assistant", "content": msg.content }));
            continue;
        }

        if let Some(imgs) = msg.images.as_ref().filter(|v| !v.is_empty()) {
            let mut blocks = vec![serde_json::json!({ "type": "text", "text": msg.content })];
            for img in imgs {
                blocks.push(serde_json::json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": img.mime_type,
                        "data": strip_data_uri_prefix(&img.data_uri),
                    }
                }));
            }
            push_anthropic_user_blocks(&mut msgs, blocks);
        } else if msgs
            .last()
            .is_some_and(|last| last.get("role").and_then(|v| v.as_str()) == Some("user"))
        {
            push_anthropic_user_blocks(
                &mut msgs,
                vec![serde_json::json!({ "type": "text", "text": msg.content })],
            );
        } else {
            msgs.push(serde_json::json!({ "role": msg.role, "content": msg.content }));
        }
    }
    let cache_control = serde_json::json!({ "type": "ephemeral" });
    if let Some(last_msg) = msgs.last_mut() {
        match last_msg.get_mut("content") {
            Some(serde_json::Value::Array(blocks)) => {
                if let Some(last_block) = blocks.last_mut().and_then(|b| b.as_object_mut()) {
                    last_block.insert("cache_control".to_string(), cache_control.clone());
                }
            }
            Some(serde_json::Value::String(s)) => {
                let text = s.clone();
                if !text.is_empty() {
                    last_msg["content"] = serde_json::json!([{
                        "type": "text",
                        "text": text,
                        "cache_control": cache_control.clone(),
                    }]);
                }
            }
            _ => {}
        }
    }

    let system_text = system_parts.join("\n\n");
    let mut body = serde_json::json!({
        "model": req.model,
        "max_tokens": max_tokens,
        "temperature": temp,
        "messages": msgs,
    });
    if let Some(mode) = normalized_thinking_mode
        .as_deref()
        .filter(|m| matches!(*m, "low" | "medium" | "high"))
    {
        if caps.thinking_control_dialect == adapter::ThinkingControlDialect::AnthropicThinking
            && max_tokens > 1024
        {
            let desired_budget = match mode {
                "low" => 1024,
                "medium" => 4096,
                _ => 8192,
            };
            let max_safe_budget = max_tokens.saturating_sub(256);
            let budget_tokens = desired_budget.min(max_safe_budget).max(1024);
            if budget_tokens < max_tokens {
                body["thinking"] = serde_json::json!({
                    "type": "enabled",
                    "budget_tokens": budget_tokens,
                });
                // Anthropic API requires temperature = 1 when extended thinking is enabled.
                body["temperature"] = serde_json::json!(1.0);
            }
        }
    }
    if !system_text.is_empty() {
        body["system"] = serde_json::json!([{
            "type": "text",
            "text": system_text,
            "cache_control": cache_control.clone(),
        }]);
    }
    if req.stream == Some(true) {
        body["stream"] = serde_json::json!(true);
    }
    if enable_tools {
        let mut tools = adapt_tools_for_capabilities(
            crate::extensions::provider().anthropic_tools_schema_for(req.allowed_tools.as_deref()),
            caps,
        );
        if !tools.is_empty() {
            if let Some(last_tool) = tools.last_mut().and_then(|t| t.as_object_mut()) {
                last_tool.insert("cache_control".to_string(), cache_control);
            }
            body["tools"] = serde_json::Value::Array(tools);
        }
    }
    (build_anthropic_endpoint(&req.base_url), body)
}
