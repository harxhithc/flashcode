use super::serialize_provider_chat_payload;
use crate::engine::ai::adapter::RateLimitClass;
use crate::engine::ai::{AiChatHttpRequest, AiChatMessage};

const FREE_FAST_REQUEST_TOKEN_LIMIT: usize = 8_000;
const REQUEST_BUDGET_SAFETY_TOKENS: usize = 192;
const REQUEST_MIN_MAX_TOKENS: u32 = 256;
struct Utf8CharCounter(usize);

impl std::io::Write for Utf8CharCounter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 += buf.iter().filter(|&&b| (b & 0xC0) != 0x80).count();
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct FilteredPromptBody<'a>(&'a serde_json::Value);

impl serde::Serialize for FilteredPromptBody<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let Some(obj) = self.0.as_object() else {
            return self.0.serialize(serializer);
        };
        let mut map = serializer.serialize_map(None)?;
        for (k, v) in obj {
            if !matches!(
                k.as_str(),
                "max_tokens" | "max_completion_tokens" | "stream"
            ) {
                map.serialize_entry(k, v)?;
            }
        }
        map.end()
    }
}

pub fn estimate_prompt_tokens_from_body(body: &serde_json::Value) -> usize {
    let mut counter = Utf8CharCounter(0);
    let _ = serde_json::to_writer(&mut counter, &FilteredPromptBody(body));
    (counter.0 * 2).div_ceil(7)
}

pub fn body_max_tokens(body: &serde_json::Value) -> u32 {
    body.get("max_tokens")
        .or_else(|| body.get("max_completion_tokens"))
        .or_else(|| body.get("options").and_then(|opts| opts.get("num_predict")))
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32
}

pub fn estimate_request_tokens_from_body(body: &serde_json::Value) -> usize {
    estimate_prompt_tokens_from_body(body) + body_max_tokens(body) as usize
}
fn truncate_middle_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let keep = max_chars / 2;
    let head: String = text.chars().take(keep).collect();
    let tail_chars: Vec<char> = text.chars().rev().take(keep).collect();
    let tail: String = tail_chars.into_iter().rev().collect();
    format!("{}\n...[truncated]...\n{}", head, tail)
}

fn compact_tool_and_long_messages(messages: &mut [AiChatMessage]) -> bool {
    let len = messages.len();
    let first_user_idx = messages.iter().position(|m| m.role == "user");
    let mut changed = false;
    for (idx, msg) in messages.iter_mut().enumerate() {
        if idx == 0 && msg.role == "system" {
            continue;
        }
        if idx + 1 == len {
            continue;
        }
        if msg.role == "tool" && msg.content.chars().count() > 180 {
            let tool = msg
                .tool_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "tool".to_string());
            msg.content = serde_json::json!({
                "compacted": true,
                "tool": tool,
            })
            .to_string();
            changed = true;
        } else if msg.role != "system"
            && Some(idx) != first_user_idx
            && msg.tool_calls.as_ref().is_none_or(|calls| calls.is_empty())
            && msg.content.chars().count() > 1200
        {
            msg.content = truncate_middle_chars(&msg.content, 1000);
            changed = true;
        }
    }
    changed
}
/// Drops the oldest non-protected message group (assistant tool call + its tool
/// results stay atomic) while preserving system, initial user goal, and latest turn.
fn drop_oldest_unprotected_message_group(messages: &mut Vec<AiChatMessage>) -> bool {
    let mut groups: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < messages.len() {
        let start = i;
        if messages[i].role == "assistant"
            && messages[i]
                .tool_calls
                .as_ref()
                .is_some_and(|calls| !calls.is_empty())
        {
            i += 1;
            while i < messages.len() && messages[i].role == "tool" {
                i += 1;
            }
        } else {
            i += 1;
        }
        groups.push((start, i));
    }
    if groups.len() <= 2 {
        return false;
    }
    let first_user_group = groups
        .iter()
        .position(|&(start, end)| messages[start..end].iter().any(|m| m.role == "user"));
    let last_group = groups.len() - 1;
    for (idx, &(start, end)) in groups.iter().enumerate() {
        if idx == 0 && messages[start].role == "system" {
            continue;
        }
        if Some(idx) == first_user_group {
            continue;
        }
        if idx == last_group {
            continue;
        }
        messages.drain(start..end);
        return true;
    }
    false
}
/// Shrinks an oversized request in place: lowers max_tokens, compacts older tool
/// outputs/long messages, and finally drops oldest unprotected history groups.
pub fn shrink_request_for_token_limit(req: &mut AiChatHttpRequest) -> bool {
    let mut changed = false;
    let current_max = req.max_tokens.unwrap_or(0);
    if current_max == 0 {
        req.max_tokens = Some(1024);
        changed = true;
    } else if current_max > REQUEST_MIN_MAX_TOKENS {
        let next = (current_max / 2).max(REQUEST_MIN_MAX_TOKENS);
        if next < current_max {
            req.max_tokens = Some(next);
            changed = true;
        }
    }
    if compact_tool_and_long_messages(&mut req.messages) {
        changed = true;
    }
    if !changed {
        changed = drop_oldest_unprotected_message_group(&mut req.messages);
    }
    if !changed {
        changed = truncate_longest_message_content(req);
    }
    changed
}
fn truncate_longest_message_content(req: &mut AiChatHttpRequest) -> bool {
    let mut longest_idx: Option<usize> = None;
    let mut longest_len = 0usize;
    for (idx, msg) in req.messages.iter().enumerate() {
        let len = msg.content.chars().count();
        if len > longest_len {
            longest_len = len;
            longest_idx = Some(idx);
        }
    }
    let Some(idx) = longest_idx else {
        return false;
    };
    if longest_len <= 200 {
        return false;
    }
    let target = (longest_len / 2).max(160);
    req.messages[idx].content = truncate_middle_chars(&req.messages[idx].content, target);
    true
}
/// Preflight token budget enforcement for tight free_fast TPM tiers.
pub fn fit_request_to_rate_limit(
    req: &mut AiChatHttpRequest,
    caps: &crate::engine::ai::adapter::ProviderCapabilities,
) -> bool {
    if caps.rate_limit_class != RateLimitClass::FreeFast {
        return false;
    }
    let mut changed = false;
    let budget = FREE_FAST_REQUEST_TOKEN_LIMIT.saturating_sub(REQUEST_BUDGET_SAFETY_TOKENS);
    for _ in 0..20 {
        let (_, body) = serialize_provider_chat_payload(req);
        let prompt_tokens = estimate_prompt_tokens_from_body(&body);
        let max_tokens = body_max_tokens(&body);
        if prompt_tokens + max_tokens as usize <= budget {
            break;
        }
        let available_output = budget.saturating_sub(prompt_tokens);
        if available_output >= REQUEST_MIN_MAX_TOKENS as usize {
            let target = (available_output as u32).min(max_tokens);
            let next = target.max(REQUEST_MIN_MAX_TOKENS);
            if next < max_tokens {
                req.max_tokens = Some(next);
                changed = true;
                continue;
            }
        }
        if shrink_request_for_token_limit(req) {
            changed = true;
            continue;
        }
        break;
    }
    changed
}
