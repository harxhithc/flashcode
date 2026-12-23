use std::collections::HashSet;

pub(super) fn validate_anthropic_messages(messages: &[serde_json::Value]) -> Result<(), String> {
    if messages[0].get("role").and_then(|v| v.as_str()) != Some("user") {
        return Err(
            "Payload validation failed: Anthropic messages must begin with a 'user' turn."
                .to_string(),
        );
    }

    let mut prev_role: Option<&str> = None;
    let mut pending_tool_use_ids: Vec<String> = Vec::new();

    for (idx, msg) in messages.iter().enumerate() {
        let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
        if role != "user" && role != "assistant" {
            return Err(format!(
                "Payload validation failed: invalid Anthropic message role '{}' at index {}.",
                role, idx
            ));
        }
        if prev_role == Some("user") && role == "user" {
            return Err(format!(
                "Payload validation failed: consecutive Anthropic 'user' messages at index {}.",
                idx
            ));
        }

        if role == "assistant" {
            if !pending_tool_use_ids.is_empty() {
                return Err(format!(
                    "Payload validation failed: Anthropic tool_use block(s) {:?} lacked immediate tool_result.",
                    pending_tool_use_ids
                ));
            }
            if let Some(blocks) = msg.get("content").and_then(|c| c.as_array()) {
                for block in blocks {
                    if block.get("type").and_then(|t| t.as_str()) == Some("tool_use") {
                        let id = block
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        let name = block
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        if id.is_empty() || name.is_empty() {
                            return Err(format!(
                                "Payload validation failed: Anthropic tool_use missing id or name at message {}.",
                                idx
                            ));
                        }
                        if !block.get("input").is_some_and(|v| v.is_object()) {
                            return Err(format!(
                                "Payload validation failed: Anthropic tool_use '{}' input must be an object.",
                                name
                            ));
                        }
                        pending_tool_use_ids.push(id.to_string());
                    }
                }
            }
        } else {
            let mut matched_ids: HashSet<String> = HashSet::new();
            if let Some(blocks) = msg.get("content").and_then(|c| c.as_array()) {
                for block in blocks {
                    if block.get("type").and_then(|t| t.as_str()) == Some("tool_result") {
                        let use_id = block
                            .get("tool_use_id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        if use_id.is_empty() || !pending_tool_use_ids.iter().any(|id| id == use_id)
                        {
                            return Err(format!(
                                "Payload validation failed: orphan Anthropic tool_result '{}' at message {}.",
                                use_id, idx
                            ));
                        }
                        matched_ids.insert(use_id.to_string());
                    }
                }
            }
            if !pending_tool_use_ids.is_empty()
                && !pending_tool_use_ids
                    .iter()
                    .all(|id| matched_ids.contains(id))
            {
                return Err(format!(
                    "Payload validation failed: missing Anthropic tool_result for tool_use at message {}.",
                    idx
                ));
            }
            pending_tool_use_ids.clear();
        }
        prev_role = Some(role);
    }

    if !pending_tool_use_ids.is_empty() {
        return Err(format!(
            "Payload validation failed: trailing Anthropic tool_use without tool_result ({:?}).",
            pending_tool_use_ids
        ));
    }

    Ok(())
}
