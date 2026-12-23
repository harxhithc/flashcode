mod anthropic;
mod openai;

use super::super::AiChatHttpRequest;
use super::schema::extract_tool_name;
use super::types::{ProtocolFamily, ProviderCapabilities};

fn validate_ollama_messages(
    messages: &[serde_json::Value],
    body: &serde_json::Value,
    caps: &ProviderCapabilities,
) -> Result<(), String> {
    let is_native_ollama = body.get("stream").is_some() && body.get("options").is_some();
    if !is_native_ollama {
        return openai::validate_openai_messages(messages, caps);
    }
    for (idx, msg) in messages.iter().enumerate() {
        if msg.get("role").and_then(|v| v.as_str()) == Some("assistant") {
            if let Some(tcs) = msg.get("tool_calls").and_then(|v| v.as_array()) {
                for tc in tcs {
                    let name = tc
                        .get("function")
                        .and_then(|f| f.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    let args_is_obj = tc
                        .get("function")
                        .and_then(|f| f.get("arguments"))
                        .is_some_and(|v| v.is_object());
                    if name.is_empty() || !args_is_obj {
                        return Err(format!(
                            "Payload validation failed: Ollama tool_call at message {} must have name and object arguments.",
                            idx
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn validate_provider_payload(
    req: &AiChatHttpRequest,
    caps: &ProviderCapabilities,
    body: &serde_json::Value,
) -> Result<(), String> {
    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if model.is_empty() {
        return Err("Payload validation failed: 'model' must be non-empty.".to_string());
    }

    let has_images = req
        .messages
        .iter()
        .any(|m| m.images.as_ref().is_some_and(|imgs| !imgs.is_empty()));
    if has_images && !caps.supports_vision {
        return Err(format!(
            "Payload validation failed: model '{}' does not support image inputs.",
            req.model
        ));
    }

    if let Some(tools) = body.get("tools").and_then(|v| v.as_array()) {
        if !caps.supports_native_tools {
            return Err(format!(
                "Payload validation failed: provider '{}' / model '{}' does not support native tools.",
                req.provider_id, req.model
            ));
        }
        if tools.len() > caps.max_tools {
            return Err(format!(
                "Payload validation failed: {} tool(s) exceed max_tools limit ({}).",
                tools.len(),
                caps.max_tools
            ));
        }
        for (idx, tool) in tools.iter().enumerate() {
            let name = extract_tool_name(tool).unwrap_or("").trim();
            if name.is_empty() {
                return Err(format!(
                    "Payload validation failed: tool at index {} has an empty name.",
                    idx
                ));
            }
        }
    }

    let messages = body
        .get("messages")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Payload validation failed: 'messages' must be an array.".to_string())?;
    if messages.is_empty() {
        return Err("Payload validation failed: 'messages' must not be empty.".to_string());
    }

    match caps.protocol_family {
        ProtocolFamily::Anthropic => anthropic::validate_anthropic_messages(messages),
        ProtocolFamily::OpenAi => openai::validate_openai_messages(messages, caps),
        ProtocolFamily::Ollama => validate_ollama_messages(messages, body, caps),
    }
}
