use std::collections::{HashMap, HashSet};

use crate::engine::ai::{AiChatMessage, AiToolCall};

pub(super) fn build_tool_call_name_map(messages: &[AiChatMessage]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for msg in messages {
        if msg.role == "assistant" {
            if let Some(tcs) = msg.tool_calls.as_ref() {
                for tc in tcs {
                    let id = tc.id.trim();
                    let name = tc.name.trim();
                    if !id.is_empty() && !name.is_empty() {
                        map.entry(id.to_string())
                            .or_insert_with(|| name.to_string());
                    }
                }
            }
        }
    }
    map
}

/// Validates and repairs an agent transcript so that:
/// - every assistant tool call has a non-empty name and globally unique non-empty ID
/// - every tool result matches an immediately preceding assistant tool call (1-to-1)
/// - orphan tool results and unmatched assistant tool calls are dropped
/// - missing tool names on tool results are resolved from the matching tool call
///
/// Returns `true` if any message or field was modified.
pub fn sanitize_agent_transcript(messages: &mut Vec<AiChatMessage>) -> bool {
    struct OpenCall {
        orig_id: String,
        effective_id: String,
        name: String,
        matched: bool,
    }

    let mut out: Vec<AiChatMessage> = Vec::with_capacity(messages.len());
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut open_calls: Vec<OpenCall> = Vec::new();
    let mut open_assistant_idx: Option<usize> = None;
    let mut repair_seq: usize = 0;
    let mut changed = false;

    let finalize_open_assistant = |out: &mut Vec<AiChatMessage>,
                                   open_calls: &mut Vec<OpenCall>,
                                   open_assistant_idx: &mut Option<usize>,
                                   changed: &mut bool| {
        let Some(idx) = open_assistant_idx.take() else {
            open_calls.clear();
            return;
        };
        let matched_ids: HashSet<String> = open_calls
            .iter()
            .filter(|c| c.matched)
            .map(|c| c.effective_id.clone())
            .collect();
        let total_calls = open_calls.len();
        open_calls.clear();

        if matched_ids.len() == total_calls {
            return;
        }
        *changed = true;
        if let Some(assistant_msg) = out.get_mut(idx) {
            if let Some(tcs) = assistant_msg.tool_calls.as_mut() {
                tcs.retain(|tc| matched_ids.contains(&tc.id));
                if tcs.is_empty() {
                    assistant_msg.tool_calls = None;
                }
            }
            if assistant_msg.tool_calls.is_none() && assistant_msg.content.trim().is_empty() {
                out.remove(idx);
            }
        }
    };

    let original = std::mem::take(messages);
    for mut msg in original {
        if msg.role == "assistant" {
            if let Some(raw_tcs) = msg.tool_calls.take() {
                finalize_open_assistant(
                    &mut out,
                    &mut open_calls,
                    &mut open_assistant_idx,
                    &mut changed,
                );

                let mut cleaned_tcs: Vec<AiToolCall> = Vec::with_capacity(raw_tcs.len());
                for mut tc in raw_tcs {
                    let trimmed_name = tc.name.trim().to_string();
                    if trimmed_name.is_empty() {
                        changed = true;
                        continue;
                    }
                    if trimmed_name != tc.name {
                        changed = true;
                        tc.name = trimmed_name;
                    }
                    let orig_id = tc.id.trim().to_string();
                    let effective_id = if orig_id.is_empty() || used_ids.contains(&orig_id) {
                        changed = true;
                        loop {
                            repair_seq += 1;
                            let candidate = if orig_id.is_empty() {
                                format!("call_repaired_{}", repair_seq)
                            } else {
                                format!("{}_{}", orig_id, repair_seq)
                            };
                            if !used_ids.contains(&candidate) {
                                break candidate;
                            }
                        }
                    } else {
                        if orig_id != tc.id {
                            changed = true;
                        }
                        orig_id.clone()
                    };
                    used_ids.insert(effective_id.clone());
                    tc.id = effective_id.clone();
                    open_calls.push(OpenCall {
                        orig_id,
                        effective_id,
                        name: tc.name.clone(),
                        matched: false,
                    });
                    cleaned_tcs.push(tc);
                }

                if cleaned_tcs.is_empty() {
                    changed = true;
                    if !msg.content.trim().is_empty() {
                        out.push(msg);
                    }
                    continue;
                }

                msg.tool_calls = Some(cleaned_tcs);
                let idx = out.len();
                out.push(msg);
                open_assistant_idx = Some(idx);
                continue;
            }
        }

        if msg.role == "tool" {
            if open_calls.is_empty() {
                changed = true;
                continue;
            }
            let raw_id = msg.tool_call_id.as_deref().unwrap_or("").trim().to_string();
            let raw_name = msg.tool_name.as_deref().unwrap_or("").trim().to_string();

            let match_pos = if !raw_id.is_empty() {
                open_calls
                    .iter()
                    .position(|c| !c.matched && (c.effective_id == raw_id || c.orig_id == raw_id))
            } else if !raw_name.is_empty() {
                open_calls
                    .iter()
                    .position(|c| !c.matched && c.name == raw_name)
            } else {
                open_calls.iter().position(|c| !c.matched)
            };

            let Some(pos) = match_pos else {
                changed = true;
                continue;
            };

            let matched_call = &mut open_calls[pos];
            matched_call.matched = true;
            if msg.tool_call_id.as_deref() != Some(matched_call.effective_id.as_str()) {
                changed = true;
                msg.tool_call_id = Some(matched_call.effective_id.clone());
            }
            let resolved_name = if raw_name.is_empty() {
                changed = true;
                matched_call.name.clone()
            } else {
                if raw_name != msg.tool_name.as_deref().unwrap_or("") {
                    changed = true;
                }
                raw_name
            };
            msg.tool_name = Some(resolved_name);
            out.push(msg);
            continue;
        }

        finalize_open_assistant(
            &mut out,
            &mut open_calls,
            &mut open_assistant_idx,
            &mut changed,
        );
        out.push(msg);
    }

    finalize_open_assistant(
        &mut out,
        &mut open_calls,
        &mut open_assistant_idx,
        &mut changed,
    );

    *messages = out;
    changed
}

pub(super) fn flatten_tool_history_to_text(messages: &mut [AiChatMessage]) {
    for msg in messages.iter_mut() {
        if msg.role == "assistant" {
            if let Some(tcs) = msg.tool_calls.take() {
                if !tcs.is_empty() && msg.content.trim().is_empty() {
                    let summary: Vec<String> = tcs
                        .iter()
                        .map(|tc| format!("{}({})", tc.name, tc.arguments))
                        .collect();
                    msg.content = format!("Called tools: {}", summary.join(", "));
                }
            }
        } else if msg.role == "tool" {
            let name = msg
                .tool_name
                .take()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "tool".to_string());
            msg.tool_call_id = None;
            msg.role = "user".to_string();
            msg.content = format!("[Tool result ({})]: {}", name, msg.content);
        }
    }
}

pub(super) fn push_anthropic_user_blocks(
    msgs: &mut Vec<serde_json::Value>,
    new_blocks: Vec<serde_json::Value>,
) {
    if new_blocks.is_empty() {
        return;
    }
    if let Some(last) = msgs.last_mut() {
        if last.get("role").and_then(|v| v.as_str()) == Some("user") {
            let mut merged = match last.get("content") {
                Some(serde_json::Value::Array(arr)) => arr.clone(),
                Some(serde_json::Value::String(s)) => {
                    if s.is_empty() {
                        Vec::new()
                    } else {
                        vec![serde_json::json!({ "type": "text", "text": s })]
                    }
                }
                _ => Vec::new(),
            };
            merged.extend(new_blocks);
            last["content"] = serde_json::Value::Array(merged);
            return;
        }
    }
    msgs.push(serde_json::json!({
        "role": "user",
        "content": new_blocks,
    }));
}
