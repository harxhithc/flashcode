use crate::engine::platform::resolve_project_data_dir;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const TRACE_RUNS_DIR: &str = "agent-runs";
const REDACTED: &str = "[REDACTED]";

/// Single event recorded during an AI agent run.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTraceEvent {
    pub timestamp_ms: u64,
    pub run_id: String,
    pub step: usize,
    pub event_type: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub tool_name: Option<String>,
    pub args_summary: Option<String>,
    pub result_summary: Option<String>,
    pub duration_ms: Option<u64>,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_creation_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_per_sec_x10: Option<u64>,
}

/// Summary metadata for a stored agent run trace file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTraceSummary {
    pub run_id: String,
    pub modified_ms: u64,
    pub event_count: usize,
    pub size_bytes: u64,
}

/// Validates that `run_id` contains only ASCII alphanumeric characters, `-`, or `_`.
pub fn validate_run_id(run_id: &str) -> Result<(), String> {
    if run_id.is_empty() {
        return Err("Invalid run_id: must not be empty".to_string());
    }
    if run_id.len() > 128 {
        return Err("Invalid run_id: exceeds maximum length of 128 characters".to_string());
    }
    if !run_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(
            "Invalid run_id: only ASCII alphanumeric characters, '-' and '_' are allowed"
                .to_string(),
        );
    }
    Ok(())
}

fn runs_dir(sketch_dir: &Path) -> PathBuf {
    resolve_project_data_dir(TRACE_RUNS_DIR, sketch_dir)
}

fn trace_file_path(sketch_dir: &Path, run_id: &str) -> Result<PathBuf, String> {
    validate_run_id(run_id)?;
    Ok(runs_dir(sketch_dir).join(format!("{}.jsonl", run_id)))
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
}

fn is_bearer_token_char(b: u8) -> bool {
    !b.is_ascii_whitespace() && !matches!(b, b'"' | b'\'' | b',' | b'}' | b']' | b')' | b';')
}

fn has_prefix_boundary(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !prev.is_ascii_alphanumeric() && prev != b'_' && prev != b'-'
}

fn match_prefixed_token(bytes: &[u8], idx: usize) -> Option<usize> {
    const PREFIXES: &[&[u8]] = &[b"github_pat_", b"ghp_", b"gsk_", b"AIza", b"sk-"];
    if !has_prefix_boundary(bytes, idx) {
        return None;
    }
    for prefix in PREFIXES {
        if bytes[idx..].starts_with(prefix) {
            let mut end = idx + prefix.len();
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            if end > idx + prefix.len() {
                return Some(end);
            }
        }
    }
    None
}

fn match_bearer_token(bytes: &[u8], idx: usize) -> Option<(usize, usize)> {
    if !has_prefix_boundary(bytes, idx) {
        return None;
    }
    let prefix = b"bearer ";
    if bytes.len() < idx + prefix.len() {
        return None;
    }
    if !bytes[idx..idx + prefix.len()].eq_ignore_ascii_case(prefix) {
        return None;
    }
    let mut token_start = idx + prefix.len();
    while token_start < bytes.len() && bytes[token_start] == b' ' {
        token_start += 1;
    }
    let mut token_end = token_start;
    while token_end < bytes.len() && is_bearer_token_char(bytes[token_end]) {
        token_end += 1;
    }
    if token_end > token_start {
        Some((token_start, token_end))
    } else {
        None
    }
}

fn match_json_api_key_value(bytes: &[u8], idx: usize) -> Option<(usize, usize)> {
    const KEY_NAMES: &[&[u8]] = &[b"\"apiKey\"", b"\"api_key\"", b"\"x-api-key\""];
    let mut after_key = None;
    for key in KEY_NAMES {
        if bytes.len() >= idx + key.len() && bytes[idx..idx + key.len()].eq_ignore_ascii_case(key) {
            after_key = Some(idx + key.len());
            break;
        }
    }
    let mut pos = after_key?;
    while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    if pos >= bytes.len() || bytes[pos] != b':' {
        return None;
    }
    pos += 1;
    while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    if pos >= bytes.len() || bytes[pos] != b'"' {
        return None;
    }
    let val_start = pos + 1;
    let mut val_end = val_start;
    while val_end < bytes.len() {
        if bytes[val_end] == b'\\' && val_end + 1 < bytes.len() {
            val_end += 2;
            continue;
        }
        if bytes[val_end] == b'"' {
            return Some((val_start, val_end));
        }
        val_end += 1;
    }
    None
}

/// Redacts common API keys, bearer tokens, and JSON `apiKey` values from `input`.
pub fn redact_secrets(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if let Some((val_start, val_end)) = match_json_api_key_value(bytes, i) {
            out.push_str(&input[i..val_start]);
            out.push_str(REDACTED);
            out.push('"');
            i = val_end + 1;
            continue;
        }
        if let Some((token_start, token_end)) = match_bearer_token(bytes, i) {
            out.push_str(&input[i..token_start]);
            out.push_str(REDACTED);
            i = token_end;
            continue;
        }
        if let Some(end) = match_prefixed_token(bytes, i) {
            out.push_str(REDACTED);
            i = end;
            continue;
        }

        let Some(ch) = input[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn redact_event(event: &AgentTraceEvent) -> AgentTraceEvent {
    let mut sanitized = event.clone();
    sanitized.args_summary = sanitized.args_summary.as_deref().map(redact_secrets);
    sanitized.result_summary = sanitized.result_summary.as_deref().map(redact_secrets);
    sanitized.error = sanitized.error.as_deref().map(redact_secrets);
    sanitized
}

/// Appends a single trace event (with secrets redacted) as a JSONL line.
pub fn append_trace_event(sketch_dir: &Path, event: &AgentTraceEvent) -> Result<(), String> {
    let path = trace_file_path(sketch_dir, &event.run_id)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create trace directory: {}", e))?;
    }

    let sanitized = redact_event(event);
    let line = serde_json::to_string(&sanitized)
        .map_err(|e| format!("Failed to serialize trace event: {}", e))?;

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("Failed to open trace file: {}", e))?;

    writeln!(file, "{}", line).map_err(|e| format!("Failed to write trace event: {}", e))
}

/// Lists recent `.jsonl` agent run traces in the app-managed project trace store, sorted newest-first.
pub fn list_traces(sketch_dir: &Path, limit: usize) -> Result<Vec<AgentTraceSummary>, String> {
    if limit == 0 {
        return Ok(Vec::new());
    }

    let dir = runs_dir(sketch_dir);
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let entries =
        fs::read_dir(&dir).map_err(|e| format!("Failed to read trace directory: {}", e))?;

    let mut summaries = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(run_id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_run_id(run_id).is_err() {
            continue;
        }

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let size_bytes = meta.len();

        let file = fs::File::open(&path)
            .map_err(|e| format!("Failed to open trace file '{}': {}", run_id, e))?;
        let reader = BufReader::new(file);
        let event_count = reader
            .lines()
            .map_while(Result::ok)
            .filter(|line| !line.trim().is_empty())
            .count();

        summaries.push(AgentTraceSummary {
            run_id: run_id.to_string(),
            modified_ms,
            event_count,
            size_bytes,
        });
    }

    summaries.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.run_id.cmp(&b.run_id))
    });
    summaries.truncate(limit);
    Ok(summaries)
}

/// Reads and parses all events from the app-managed `agent-runs/<run_id>.jsonl` trace.
pub fn read_trace(sketch_dir: &Path, run_id: &str) -> Result<Vec<AgentTraceEvent>, String> {
    let path = trace_file_path(sketch_dir, run_id)?;
    let file =
        fs::File::open(&path).map_err(|e| format!("Failed to open trace '{}': {}", run_id, e))?;
    let reader = BufReader::new(file);

    let mut events = Vec::new();
    for (idx, line) in reader.lines().enumerate() {
        let line = line.map_err(|e| format!("Failed to read line {}: {}", idx + 1, e))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let event: AgentTraceEvent = serde_json::from_str(trimmed)
            .map_err(|e| format!("Failed to parse trace event on line {}: {}", idx + 1, e))?;
        events.push(event);
    }

    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_sketch_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "flashcode_agent_trace_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cleanup_sketch_dir(dir: &Path) {
        crate::engine::platform::cleanup_sketch_storage_dir(dir);
    }

    fn sample_event(run_id: &str, step: usize) -> AgentTraceEvent {
        AgentTraceEvent {
            timestamp_ms: 1_700_000_000_000 + step as u64,
            run_id: run_id.to_string(),
            step,
            event_type: "tool_call".to_string(),
            provider: Some("groq".to_string()),
            model: Some("llama-3.3-70b".to_string()),
            tool_name: Some("compile_sketch".to_string()),
            args_summary: Some("fqbn=esp32:esp32:esp32".to_string()),
            result_summary: Some("ok".to_string()),
            duration_ms: Some(42),
            error: None,
            prompt_tokens: None,
            completion_tokens: None,
            cached_tokens: None,
            cache_creation_tokens: None,
            ttft_ms: None,
            thinking_mode: None,
            tokens_per_sec_x10: None,
        }
    }

    #[test]
    fn redacts_all_secret_patterns() {
        let input = concat!(
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig ",
            "groq=gsk_1234567890abcdef ",
            "google=AIzaSyDummyKey123456 ",
            "openai=sk-proj-abcdef123456 ",
            "gh=ghp_abcDEF1234567890 ",
            "pat=github_pat_11ABCDEF_xyz ",
            "{\"apiKey\":\"my-secret-value-99\"}"
        );
        let redacted = redact_secrets(input);

        assert!(!redacted.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(!redacted.contains("gsk_1234567890abcdef"));
        assert!(!redacted.contains("AIzaSyDummyKey123456"));
        assert!(!redacted.contains("sk-proj-abcdef123456"));
        assert!(!redacted.contains("ghp_abcDEF1234567890"));
        assert!(!redacted.contains("github_pat_11ABCDEF_xyz"));
        assert!(!redacted.contains("my-secret-value-99"));

        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(redacted.contains("{\"apiKey\":\"[REDACTED]\"}"));
    }

    #[test]
    fn does_not_redact_normal_words_with_sk_dash() {
        let input = "task-123 disk-0 mask-bit";
        assert_eq!(redact_secrets(input), input);
    }

    #[test]
    fn rejects_invalid_run_ids() {
        let dir = temp_sketch_dir("invalid_run_id");
        let invalid_ids = ["", "../escape", "a/b", "a\\b", "run.1", "run id", "a..b"];

        for bad in invalid_ids {
            let ev = sample_event(bad, 1);
            assert!(
                append_trace_event(&dir, &ev).is_err(),
                "expected error for run_id {:?}",
                bad
            );
            assert!(
                read_trace(&dir, bad).is_err(),
                "expected read_trace error for run_id {:?}",
                bad
            );
        }

        cleanup_sketch_dir(&dir);
    }

    #[test]
    fn append_list_and_read_round_trip() {
        let dir = temp_sketch_dir("round_trip");

        let mut ev1 = sample_event("run_alpha-01", 1);
        ev1.args_summary = Some("header=Bearer secret_tok_123".to_string());
        ev1.error = Some("failed with sk-secret999".to_string());

        let ev2 = sample_event("run_alpha-01", 2);
        let ev3 = sample_event("run_beta_02", 1);

        append_trace_event(&dir, &ev1).unwrap();
        append_trace_event(&dir, &ev2).unwrap();
        append_trace_event(&dir, &ev3).unwrap();
        assert!(
            !dir.join(".flashcode").exists(),
            "agent traces must be stored outside the sketch directory"
        );

        let summaries = list_traces(&dir, 10).unwrap();
        assert_eq!(summaries.len(), 2);

        let alpha = summaries
            .iter()
            .find(|s| s.run_id == "run_alpha-01")
            .expect("missing run_alpha-01");
        assert_eq!(alpha.event_count, 2);
        assert!(alpha.size_bytes > 0);

        let limited = list_traces(&dir, 1).unwrap();
        assert_eq!(limited.len(), 1);

        let events = read_trace(&dir, "run_alpha-01").unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].step, 1);
        assert_eq!(
            events[0].args_summary.as_deref(),
            Some("header=Bearer [REDACTED]")
        );
        assert_eq!(events[0].error.as_deref(), Some("failed with [REDACTED]"));
        assert_eq!(events[1], ev2);

        cleanup_sketch_dir(&dir);
    }

    #[test]
    fn token_usage_fields_round_trip_and_omit_none() {
        let dir = temp_sketch_dir("token_usage");

        let bare = sample_event("run_tokens-01", 1);
        let bare_json = serde_json::to_string(&bare).unwrap();
        assert!(!bare_json.contains("promptTokens"));
        assert!(!bare_json.contains("completionTokens"));
        assert!(!bare_json.contains("cachedTokens"));
        assert!(!bare_json.contains("cacheCreationTokens"));
        assert!(!bare_json.contains("ttftMs"));
        assert!(!bare_json.contains("thinkingMode"));
        assert!(!bare_json.contains("tokensPerSecX10"));

        let mut with_usage = sample_event("run_tokens-01", 2);
        with_usage.event_type = "llm_response".to_string();
        with_usage.prompt_tokens = Some(1200);
        with_usage.completion_tokens = Some(340);
        with_usage.cached_tokens = Some(800);
        with_usage.cache_creation_tokens = Some(128);
        with_usage.ttft_ms = Some(420);
        with_usage.thinking_mode = Some("off".to_string());
        with_usage.tokens_per_sec_x10 = Some(22);

        let usage_json = serde_json::to_string(&with_usage).unwrap();
        assert!(usage_json.contains("\"promptTokens\":1200"));
        assert!(usage_json.contains("\"completionTokens\":340"));
        assert!(usage_json.contains("\"cachedTokens\":800"));
        assert!(usage_json.contains("\"cacheCreationTokens\":128"));
        assert!(usage_json.contains("\"ttftMs\":420"));
        assert!(usage_json.contains("\"thinkingMode\":\"off\""));
        assert!(usage_json.contains("\"tokensPerSecX10\":22"));

        append_trace_event(&dir, &bare).unwrap();
        append_trace_event(&dir, &with_usage).unwrap();

        let events = read_trace(&dir, "run_tokens-01").unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0], bare);
        assert_eq!(events[1], with_usage);

        cleanup_sketch_dir(&dir);
    }
}
