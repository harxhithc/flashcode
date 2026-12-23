use std::collections::HashMap;

use super::super::endpoints::{
    build_chat_completions_url, is_lmstudio_provider, is_local_ai_provider,
};
use super::super::transcript::build_tool_call_name_map;
use super::{resolve_gemini_extra_content, PayloadContext};
use crate::engine::ai::adapter::{self, adapt_tools_for_capabilities, ToolDialect};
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
    let base_model = ctx.base_model.as_str();
    let is_hybrid_model = ctx.is_hybrid_model;

    let prefer_empty_assistant_content = matches!(
        caps.tool_dialect,
        ToolDialect::Vllm | ToolDialect::GeminiOpenAi
    );
    let is_gemini_openai = caps.tool_dialect == ToolDialect::GeminiOpenAi;
    let global_tool_names = build_tool_call_name_map(&req.messages);
    let mut scoped_tool_names: HashMap<String, String> = HashMap::new();
    let msgs: Vec<serde_json::Value> = req
        .messages
        .iter()
        .map(|msg| {
            if msg.role == "tool" {
                let call_id = msg.tool_call_id.as_deref().unwrap_or("").trim().to_string();
                let resolved_name = msg
                    .tool_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        if call_id.is_empty() {
                            None
                        } else {
                            scoped_tool_names
                                .get(&call_id)
                                .or_else(|| global_tool_names.get(&call_id))
                                .cloned()
                        }
                    });
                let mut obj = serde_json::json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": msg.content,
                });
                if let Some(name) = resolved_name {
                    obj["name"] = serde_json::Value::String(name);
                }
                return obj;
            }
            if msg.role == "assistant" {
                if let Some(tcs) = msg.tool_calls.as_ref().filter(|v| !v.is_empty()) {
                    for tc in tcs {
                        let id = tc.id.trim();
                        let name = tc.name.trim();
                        if !id.is_empty() && !name.is_empty() {
                            scoped_tool_names.insert(id.to_string(), name.to_string());
                        }
                    }
                    let formatted_tcs: Vec<serde_json::Value> = tcs
                        .iter()
                        .map(|tc| {
                            let mut obj = serde_json::json!({
                                "id": tc.id,
                                "type": "function",
                                "function": {
                                    "name": tc.name,
                                    "arguments": serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".to_string()),
                                }
                            });
                            if is_gemini_openai {
                                obj["extra_content"] = resolve_gemini_extra_content(tc);
                            }
                            obj
                        })
                        .collect();
                    let content_val = if msg.content.trim().is_empty() {
                        if prefer_empty_assistant_content {
                            serde_json::json!("")
                        } else {
                            serde_json::Value::Null
                        }
                    } else {
                        serde_json::json!(msg.content)
                    };
                    return serde_json::json!({
                        "role": "assistant",
                        "content": content_val,
                        "tool_calls": formatted_tcs,
                    });
                }
            }
            match msg.images.as_ref().filter(|v| !v.is_empty()) {
                Some(imgs) => {
                    let mut parts = vec![serde_json::json!({ "type": "text", "text": msg.content })];
                    for img in imgs {
                        parts.push(serde_json::json!({
                            "type": "image_url",
                            "image_url": { "url": img.data_uri },
                        }));
                    }
                    serde_json::json!({ "role": msg.role, "content": parts })
                }
                None => serde_json::json!({ "role": msg.role, "content": msg.content }),
            }
        })
        .collect();
    let is_openai_reasoning =
        adapter::is_openai_reasoning_model(&req.provider_id, &req.base_url, &req.model);
    let mut body = if is_openai_reasoning {
        serde_json::json!({
            "model": req.model,
            "messages": msgs,
            "max_completion_tokens": max_tokens,
        })
    } else {
        serde_json::json!({
            "model": req.model,
            "messages": msgs,
            "temperature": temp,
            "max_tokens": max_tokens,
        })
    };
    let is_ollama_compat = adapter::is_ollama_endpoint(&req.provider_id, &req.base_url);
    let is_vllm_or_lmstudio = adapter::is_vllm_endpoint(&req.provider_id, &req.base_url);
    let is_nvidia = req.provider_id.trim().eq_ignore_ascii_case("nvidia")
        || req.base_url.to_ascii_lowercase().contains("nvidia.com");
    let is_loopback_compat =
        is_local_ai_provider(&req.provider_id, &req.base_url) && !is_ollama_compat;
    let is_hybrid_local = is_hybrid_model
        || (is_lmstudio_provider(&req.provider_id, &req.base_url)
            && (base_model.is_empty() || base_model == "local-model"));

    let wants_disable_thinking = normalized_thinking_mode.as_deref() == Some("off")
        || (normalized_thinking_mode
            .as_deref()
            .is_none_or(|m| m == "auto")
            && matches!(
                normalized_reasoning_effort.as_deref(),
                Some("none") | Some("minimal")
            ));
    let requested_effort = normalized_thinking_mode
        .as_deref()
        .filter(|m| matches!(*m, "low" | "medium" | "high"))
        .or_else(|| {
            normalized_reasoning_effort
                .as_deref()
                .filter(|s| matches!(*s, "low" | "medium" | "high"))
        });

    if is_ollama_compat {
        if is_hybrid_model {
            // Ollama's OpenAI-compatible /v1/chat/completions ignores `think` and uses `reasoning_effort`.
            if wants_disable_thinking {
                body["reasoning_effort"] =
                    serde_json::json!(if base_model.starts_with("gpt-oss-") {
                        "low"
                    } else {
                        "none"
                    });
            } else if let Some(mode) = requested_effort {
                body["reasoning_effort"] = serde_json::json!(mode);
            }
        }
    } else if ((is_vllm_or_lmstudio || is_loopback_compat) && is_hybrid_local)
        || (is_nvidia && is_hybrid_model)
    {
        if wants_disable_thinking {
            let is_gpt_oss = base_model.starts_with("gpt-oss-");
            body["reasoning_effort"] = serde_json::json!(if is_gpt_oss { "low" } else { "none" });
            body["chat_template_kwargs"] = serde_json::json!({ "enable_thinking": false });
            if is_gpt_oss {
                body["include_reasoning"] = serde_json::json!(false);
            }
        } else if let Some(mode) = requested_effort {
            body["reasoning_effort"] = serde_json::json!(mode);
            body["chat_template_kwargs"] = serde_json::json!({ "enable_thinking": true });
        }
    } else if adapter::is_openrouter_endpoint(&req.provider_id, &req.base_url)
        && caps.supports_reasoning_effort
    {
        // OpenRouter uses the nested `reasoning` object (`enabled`/`effort`/`exclude`) per docs.
        if wants_disable_thinking {
            body["reasoning"] = serde_json::json!({
                "enabled": false,
                "exclude": true,
            });
        } else if let Some(mode) = requested_effort {
            body["reasoning"] = serde_json::json!({
                "enabled": true,
                "effort": mode,
            });
        }
    } else if adapter::is_groq_endpoint(&req.provider_id, &req.base_url)
        && caps.supports_reasoning_effort
    {
        if base_model.starts_with("gpt-oss-") {
            // Groq gpt-oss models reject `reasoning_effort: "none"` (400) and suppress reasoning
            // output via `include_reasoning: false` (mutually exclusive with `reasoning_format`).
            if wants_disable_thinking {
                body["reasoning_effort"] = serde_json::json!("low");
                body["include_reasoning"] = serde_json::json!(false);
            } else if let Some(mode) = requested_effort {
                body["reasoning_effort"] = serde_json::json!(mode);
                body["include_reasoning"] = serde_json::json!(true);
            }
        } else if base_model.starts_with("deepseek-r1") {
            if wants_disable_thinking {
                body["reasoning_format"] = serde_json::json!("hidden");
            } else if requested_effort.is_some() {
                body["reasoning_format"] = serde_json::json!("parsed");
            }
        } else if base_model.starts_with("qwen3") || base_model.starts_with("qwq") {
            if wants_disable_thinking {
                body["reasoning_effort"] = serde_json::json!("none");
            } else if let Some(mode) = requested_effort {
                let effective = if base_model.starts_with("qwen3.8") {
                    mode
                } else {
                    "default"
                };
                body["reasoning_effort"] = serde_json::json!(effective);
            }
        }
    } else if caps.supports_reasoning_effort {
        let off_effort = if adapter::is_gemini_endpoint(&req.provider_id, &req.base_url, base_model)
        {
            if base_model.starts_with("gemini-2.5-flash") {
                "none"
            } else if base_model.starts_with("gemini-3-flash")
                || base_model.starts_with("gemini-3.1-flash-lite")
            {
                "minimal"
            } else {
                "low"
            }
        } else if base_model.starts_with("gpt-5.1")
            || base_model.starts_with("gpt-5.2")
            || base_model.starts_with("gpt-5.4")
        {
            "none"
        } else if base_model.starts_with("gpt-5") {
            "minimal"
        } else {
            "low"
        };
        if wants_disable_thinking {
            body["reasoning_effort"] = serde_json::json!(off_effort);
        } else if let Some(mode) = requested_effort {
            body["reasoning_effort"] = serde_json::json!(mode);
        }
    }
    if req.stream == Some(true) {
        body["stream"] = serde_json::json!(true);
        body["stream_options"] = serde_json::json!({ "include_usage": true });
    }
    if enable_tools {
        let tools = adapt_tools_for_capabilities(
            crate::extensions::provider().openai_tools_schema_for(req.allowed_tools.as_deref()),
            caps,
        );
        if !tools.is_empty() {
            body["tools"] = serde_json::Value::Array(tools);
            body["tool_choice"] = serde_json::json!("auto");
        }
    }
    if adapter::is_openrouter_endpoint(&req.provider_id, &req.base_url) {
        if let Some(fallbacks) = req.fallback_models.as_ref() {
            let mut models_list = vec![req.model.trim().to_string()];
            for candidate in fallbacks {
                let trimmed = candidate.trim();
                if !trimmed.is_empty() && !models_list.iter().any(|existing| existing == trimmed) {
                    models_list.push(trimmed.to_string());
                }
            }
            if models_list.len() > 1 {
                body["models"] = serde_json::json!(models_list);
            }
        }
        if let Some(prefs) = req.openrouter_provider.as_ref() {
            let mut provider_obj = serde_json::Map::new();
            if let Some(sort) = prefs
                .sort
                .as_deref()
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .filter(|s| matches!(s.as_str(), "price" | "throughput" | "latency"))
            {
                provider_obj.insert("sort".to_string(), serde_json::Value::String(sort));
            }
            if let Some(allow_fallbacks) = prefs.allow_fallbacks {
                provider_obj.insert(
                    "allow_fallbacks".to_string(),
                    serde_json::Value::Bool(allow_fallbacks),
                );
            }
            if let Some(dc) = prefs
                .data_collection
                .as_deref()
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .filter(|s| matches!(s.as_str(), "allow" | "deny"))
            {
                provider_obj.insert("data_collection".to_string(), serde_json::Value::String(dc));
            }
            if prefs.zdr == Some(true) {
                provider_obj.insert("zdr".to_string(), serde_json::Value::Bool(true));
            }
            for (key, list) in [
                ("order", prefs.order.as_ref()),
                ("ignore", prefs.ignore.as_ref()),
            ] {
                if let Some(items) = list {
                    let cleaned: Vec<serde_json::Value> = items
                        .iter()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .map(|s| serde_json::Value::String(s.to_string()))
                        .collect();
                    if !cleaned.is_empty() {
                        provider_obj.insert(key.to_string(), serde_json::Value::Array(cleaned));
                    }
                }
            }
            if !provider_obj.is_empty() {
                body["provider"] = serde_json::Value::Object(provider_obj);
            }
        }
    }
    (build_chat_completions_url(&req.base_url), body)
}
