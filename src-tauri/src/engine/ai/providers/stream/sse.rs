use std::time::Instant;

use super::super::payload::parse_openai_tool_extra_content;
use super::super::response::parse_openai_usage;
use super::super::AiStreamDeltaEvent;
use super::tool_calls::{merge_extra_content, AnthropicStreamUsage, PartialStreamToolCall};
use super::{emit_stream_event, StreamEventSink, ThinkTagStreamParser};
use crate::engine::ai::AiTokenUsage;

pub(super) struct SseState<'a> {
    pub(super) is_anthropic: bool,
    pub(super) app: Option<&'a tauri::AppHandle>,
    pub(super) sink: Option<&'a StreamEventSink>,
    pub(super) reply: String,
    pub(super) tool_calls_map: std::collections::BTreeMap<usize, PartialStreamToolCall>,
    pub(super) stream_error: Option<String>,
    pub(super) openai_usage: Option<AiTokenUsage>,
    pub(super) anthropic_usage: AnthropicStreamUsage,
    pub(super) saw_token_activity: bool,
    pub(super) think_parser: ThinkTagStreamParser,
    pub(super) reasoning_tokens: u32,
    pub(super) output_tokens: u32,
    pub(super) stream_start: Instant,
}

impl<'a> SseState<'a> {
    pub(super) fn new(
        is_anthropic: bool,
        app: Option<&'a tauri::AppHandle>,
        sink: Option<&'a StreamEventSink>,
    ) -> Self {
        Self {
            is_anthropic,
            app,
            sink,
            reply: String::new(),
            tool_calls_map: std::collections::BTreeMap::new(),
            stream_error: None,
            openai_usage: None,
            anthropic_usage: AnthropicStreamUsage::default(),
            saw_token_activity: false,
            think_parser: ThinkTagStreamParser::default(),
            reasoning_tokens: 0,
            output_tokens: 0,
            stream_start: Instant::now(),
        }
    }

    pub(super) fn elapsed_ms(&self) -> u64 {
        self.stream_start.elapsed().as_millis() as u64
    }

    pub(super) fn emit_phase(
        &self,
        phase: &str,
        delta: &str,
        tool_name: Option<&str>,
        turn_start: bool,
        reasoning_delta: Option<&str>,
        token_count: Option<u32>,
    ) {
        emit_stream_event(
            self.app,
            self.sink,
            AiStreamDeltaEvent {
                delta: delta.to_string(),
                is_tool_call: tool_name.is_some(),
                tool_name: tool_name.map(ToString::to_string),
                turn_start,
                phase: Some(phase.to_string()),
                reasoning_delta: reasoning_delta.map(ToString::to_string),
                token_count,
                elapsed_ms: Some(self.elapsed_ms()),
            },
        );
    }

    pub(super) fn emit_reasoning(&mut self, reasoning: &str, mark_active: bool) {
        if mark_active {
            self.saw_token_activity = true;
        }
        self.reasoning_tokens = self.reasoning_tokens.saturating_add(1);
        self.emit_phase(
            "reasoning",
            "",
            None,
            false,
            Some(reasoning),
            Some(self.reasoning_tokens),
        );
    }

    pub(super) fn emit_visible_and_reasoning(
        &mut self,
        visible: &str,
        reasoning: &str,
        mark_active: bool,
    ) {
        if !reasoning.is_empty() {
            self.emit_reasoning(reasoning, mark_active);
        }
        if !visible.is_empty() {
            if mark_active {
                self.saw_token_activity = true;
            }
            self.output_tokens = self.output_tokens.saturating_add(1);
            self.reply.push_str(visible);
            self.emit_phase(
                "generating",
                visible,
                None,
                false,
                None,
                Some(self.output_tokens),
            );
        }
    }

    fn emit_content_through_think_parser(&mut self, text: &str) {
        let (visible, reasoning) = self.think_parser.push_chunk(text);
        self.emit_visible_and_reasoning(&visible, &reasoning, true);
    }

    pub(super) fn process_frame(&mut self, event_name: &str, data: &str) {
        let trimmed = data.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            return;
        }
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            return;
        };

        if let Some(err_obj) = parsed.get("error").filter(|v| !v.is_null()) {
            if let Some(msg) = err_obj
                .get("message")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                self.stream_error = Some(msg.trim().to_string());
            }
        }

        if self.is_anthropic {
            self.process_anthropic_frame(event_name, &parsed);
            return;
        }

        if let Some(u) = parse_openai_usage(&parsed) {
            self.openai_usage = Some(u);
        }

        let choice = &parsed["choices"][0];
        let delta = if choice.get("delta").is_some_and(|v| v.is_object()) {
            &choice["delta"]
        } else {
            &choice["message"]
        };

        if let Some(reasoning_text) = extract_sse_delta_reasoning(delta) {
            self.emit_reasoning(reasoning_text, true);
        }

        if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
            if !text.is_empty() {
                self.emit_content_through_think_parser(text);
            }
        }

        if let Some(arr) = delta.get("tool_calls").and_then(|v| v.as_array()) {
            for (pos, tc) in arr.iter().enumerate() {
                let idx = tc
                    .get("index")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                    .unwrap_or(pos);
                let mut emit_name: Option<String> = None;
                {
                    let entry = self.tool_calls_map.entry(idx).or_default();
                    if let Some(id) = tc
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        entry.id = id.to_string();
                    }
                    if let Some(name) = tc["function"].get("name").and_then(|v| v.as_str()) {
                        if !name.is_empty() {
                            self.saw_token_activity = true;
                            entry.name.push_str(name);
                            if !entry.emitted_name {
                                entry.emitted_name = true;
                                emit_name = Some(entry.name.clone());
                            }
                        }
                    }
                    let raw_args = &tc["function"]["arguments"];
                    if let Some(frag) = raw_args.as_str() {
                        if !frag.is_empty() {
                            self.saw_token_activity = true;
                        }
                        entry.args_buf.push_str(frag);
                    } else if raw_args.is_object() {
                        self.saw_token_activity = true;
                        entry.args_value = Some(raw_args.clone());
                    }
                    if let Some(ec) = parse_openai_tool_extra_content(tc) {
                        merge_extra_content(&mut entry.extra_content, ec);
                    }
                }
                if let Some(name) = emit_name {
                    self.emit_phase("tool_calling", "", Some(&name), false, None, None);
                }
            }
        }
    }

    fn process_anthropic_frame(&mut self, event_name: &str, parsed: &serde_json::Value) {
        let ev_type = parsed
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or(event_name);
        match ev_type {
            "message_start" => {
                if let Some(usage_obj) = parsed
                    .get("message")
                    .and_then(|m| m.get("usage"))
                    .and_then(|u| u.as_object())
                {
                    self.anthropic_usage.merge_usage_object(usage_obj);
                }
            }
            "message_delta" => {
                if let Some(usage_obj) = parsed.get("usage").and_then(|u| u.as_object()) {
                    self.anthropic_usage.merge_usage_object(usage_obj);
                }
            }
            "content_block_start" => {
                let idx = parsed.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let block = &parsed["content_block"];
                if block.get("type").and_then(|v| v.as_str()) == Some("tool_use") {
                    let id = block
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("tu_{}", idx));
                    let name = block
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let entry = self.tool_calls_map.entry(idx).or_default();
                    entry.id = id;
                    entry.name = name.clone();
                    if !name.is_empty() && !entry.emitted_name {
                        entry.emitted_name = true;
                        self.saw_token_activity = true;
                        self.emit_phase("tool_calling", "", Some(&name), false, None, None);
                    }
                }
            }
            "content_block_delta" => {
                let idx = parsed.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let delta = &parsed["delta"];
                match delta.get("type").and_then(|v| v.as_str()) {
                    Some("text_delta") => {
                        if let Some(t) = delta.get("text").and_then(|v| v.as_str()) {
                            if !t.is_empty() {
                                self.emit_content_through_think_parser(t);
                            }
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(thinking) = delta
                            .get("thinking")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                        {
                            self.emit_reasoning(thinking, true);
                        }
                    }
                    Some("input_json_delta") => {
                        if let Some(partial) = delta.get("partial_json").and_then(|v| v.as_str()) {
                            if !partial.is_empty() {
                                self.saw_token_activity = true;
                            }
                            self.tool_calls_map
                                .entry(idx)
                                .or_default()
                                .args_buf
                                .push_str(partial);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    pub(super) fn drain_lines(
        &mut self,
        raw_buf: &mut Vec<u8>,
        event_name: &mut String,
        data_lines: &mut Vec<String>,
    ) {
        while let Some(nl_pos) = raw_buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = raw_buf.drain(..=nl_pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            let line = line.trim_end_matches(['\r', '\n']);

            if line.is_empty() {
                if !data_lines.is_empty() {
                    let payload = data_lines.join("\n");
                    data_lines.clear();
                    self.process_frame(event_name, &payload);
                }
                event_name.clear();
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            if let Some(ev) = line.strip_prefix("event:") {
                *event_name = ev.trim().to_string();
            } else if let Some(d) = line.strip_prefix("data:") {
                data_lines.push(d.trim_start().to_string());
            }
        }
    }
}

fn extract_sse_delta_reasoning(delta: &serde_json::Value) -> Option<&str> {
    ["reasoning_content", "reasoning", "thinking"]
        .iter()
        .find_map(|key| {
            delta
                .get(*key)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
        })
}
