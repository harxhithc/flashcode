use std::collections::{HashMap, HashSet};

use super::super::types::{ProviderCapabilities, ToolDialect};

pub(super) fn validate_openai_messages(
    messages: &[serde_json::Value],
    caps: &ProviderCapabilities,
) -> Result<(), String> {
    let mut open_call_ids: HashMap<String, String> = HashMap::new();
    let mut matched_ids: HashSet<String> = HashSet::new();

    for (idx, msg) in messages.iter().enumerate() {
        let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
        if role == "assistant" {
            if !open_call_ids.is_empty() && matched_ids.len() != open_call_ids.len() {
                return Err(format!(
                    "Payload validation failed: unmatched assistant tool_calls before message {}.",
                    idx
                ));
            }
            open_call_ids.clear();
            matched_ids.clear();

            if let Some(tcs) = msg.get("tool_calls").and_then(|v| v.as_array()) {
                for tc in tcs {
                    let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let name = tc
                        .get("function")
                        .and_then(|f| f.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    let args_is_str = tc
                        .get("function")
                        .and_then(|f| f.get("arguments"))
                        .is_some_and(|v| v.is_string());
                    if id.is_empty() || name.is_empty() {
                        return Err(format!(
                            "Payload validation failed: assistant tool_call missing id or name at message {}.",
                            idx
                        ));
                    }
                    if !args_is_str {
                        return Err(format!(
                            "Payload validation failed: OpenAI tool_call '{}' arguments must be a JSON string.",
                            name
                        ));
                    }
                    if caps.tool_dialect == ToolDialect::GeminiOpenAi {
                        let has_sig = tc
                            .get("extra_content")
                            .and_then(|ec| ec.get("google"))
                            .and_then(|g| g.get("thought_signature"))
                            .and_then(|s| s.as_str())
                            .is_some_and(|s| !s.trim().is_empty());
                        if !has_sig {
                            return Err(format!(
                                "Payload validation failed: Gemini tool_call '{}' missing extra_content.google.thought_signature at message {}.",
                                name, idx
                            ));
                        }
                    }
                    if open_call_ids
                        .insert(id.to_string(), name.to_string())
                        .is_some()
                    {
                        return Err(format!(
                            "Payload validation failed: duplicate tool_call id '{}' at message {}.",
                            id, idx
                        ));
                    }
                }
            }
        } else if role == "tool" {
            let call_id = msg
                .get("tool_call_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if call_id.is_empty() || !open_call_ids.contains_key(call_id) {
                return Err(format!(
                    "Payload validation failed: orphan tool result '{}' at message {}.",
                    call_id, idx
                ));
            }
            if !matched_ids.insert(call_id.to_string()) {
                return Err(format!(
                    "Payload validation failed: duplicate tool result for '{}' at message {}.",
                    call_id, idx
                ));
            }
            if caps.requires_tool_result_name {
                let name = msg
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if name.is_empty() {
                    return Err(format!(
                        "Payload validation failed: provider dialect {:?} requires 'name' on tool result at message {}.",
                        caps.tool_dialect, idx
                    ));
                }
            }
        } else if !open_call_ids.is_empty() && matched_ids.len() != open_call_ids.len() {
            return Err(format!(
                "Payload validation failed: assistant tool_calls were not followed by all tool results before message {}.",
                idx
            ));
        } else {
            open_call_ids.clear();
            matched_ids.clear();
        }
    }

    if !open_call_ids.is_empty() && matched_ids.len() != open_call_ids.len() {
        return Err(
            "Payload validation failed: trailing assistant tool_calls missing tool results."
                .to_string(),
        );
    }

    Ok(())
}
