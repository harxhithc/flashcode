// SPDX-License-Identifier: Apache-2.0
//! Zero-overhead-when-disabled opt-in stage tracing (`FLASHCODE_PERF_TRACE=1`).
//! Emits JSONL records to `FLASHCODE_PERF_TRACE_FILE` or stderr without logging
//! sketch contents, paths, credentials, or raw compiler output.

use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::{self, BufWriter, Write};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

struct TraceSink {
    origin: Instant,
    writer: Mutex<Box<dyn Write + Send>>,
}

impl TraceSink {
    fn from_env_values(flag: Option<&str>, file_path: Option<&str>) -> Option<Self> {
        let enabled = matches!(flag.map(str::trim), Some("1") | Some("true") | Some("TRUE"));
        if !enabled {
            return None;
        }
        let writer: Box<dyn Write + Send> = match file_path.map(str::trim).filter(|p| !p.is_empty())
        {
            Some(path) => match OpenOptions::new().create(true).append(true).open(path) {
                Ok(file) => Box::new(BufWriter::new(file)),
                Err(_) => Box::new(BufWriter::new(io::stderr())),
            },
            None => Box::new(BufWriter::new(io::stderr())),
        };
        Some(Self {
            origin: Instant::now(),
            writer: Mutex::new(writer),
        })
    }

    #[cfg(test)]
    fn from_file(file: std::fs::File) -> Self {
        Self {
            origin: Instant::now(),
            writer: Mutex::new(Box::new(BufWriter::new(file))),
        }
    }

    fn write_record(&self, span: &str, phase: &str, dur_us: u64, meta: Value) {
        let ts_ms = self.origin.elapsed().as_secs_f64() * 1000.0;
        let line = format_record(ts_ms, span, phase, dur_us, meta);
        if let Ok(mut guard) = self.writer.lock() {
            let _ = guard.write_all(line.as_bytes());
            let _ = guard.write_all(b"\n");
            let _ = guard.flush();
        }
    }
}

fn format_record(ts_ms: f64, span: &str, phase: &str, dur_us: u64, meta: Value) -> String {
    json!({
        "ts_ms": (ts_ms * 1000.0).round() / 1000.0,
        "span": span,
        "phase": phase,
        "dur_us": dur_us,
        "meta": meta,
    })
    .to_string()
}

static TRACE_SINK: OnceLock<Option<TraceSink>> = OnceLock::new();

fn sink() -> Option<&'static TraceSink> {
    TRACE_SINK
        .get_or_init(|| {
            let flag = std::env::var("FLASHCODE_PERF_TRACE").ok();
            let file_path = std::env::var("FLASHCODE_PERF_TRACE_FILE").ok();
            TraceSink::from_env_values(flag.as_deref(), file_path.as_deref())
        })
        .as_ref()
}

/// Returns `true` when `FLASHCODE_PERF_TRACE=1` (or `true`) was set at first probe.
#[inline]
pub fn is_enabled() -> bool {
    sink().is_some()
}

/// Emits a point-in-time marker event when tracing is enabled.
#[inline]
pub fn event(span: &str, phase: &str, meta: Value) {
    if let Some(s) = sink() {
        s.write_record(span, phase, 0, meta);
    }
}

/// Emits a completed duration event in microseconds when tracing is enabled.
#[inline]
pub fn record(span: &str, phase: &str, dur_us: u64, meta: Value) {
    if let Some(s) = sink() {
        s.write_record(span, phase, dur_us, meta);
    }
}

/// Captures a monotonic start instant only when tracing is enabled.
#[inline]
pub fn now() -> Option<Instant> {
    if is_enabled() {
        Some(Instant::now())
    } else {
        None
    }
}

/// Finishes a timing started by [`now`] when tracing is enabled.
#[inline]
pub fn finish(start: Option<Instant>, span: &str, phase: &str, meta: Value) {
    if let (Some(t0), Some(s)) = (start, sink()) {
        let dur_us = u64::try_from(t0.elapsed().as_micros()).unwrap_or(u64::MAX);
        s.write_record(span, phase, dur_us, meta);
    }
}

/// RAII duration span that emits on `finish` or `Drop` without allocating when disabled.
pub struct SpanGuard {
    inner: Option<(&'static str, &'static str, Instant)>,
}

impl SpanGuard {
    #[inline]
    pub fn start(name: &'static str, phase: &'static str) -> Self {
        Self {
            inner: now().map(|t0| (name, phase, t0)),
        }
    }

    #[inline]
    pub fn finish(mut self, meta: Value) {
        if let Some((name, phase, t0)) = self.inner.take() {
            finish(Some(t0), name, phase, meta);
        }
    }
}

impl Drop for SpanGuard {
    fn drop(&mut self) {
        if let Some((name, phase, t0)) = self.inner.take() {
            finish(Some(t0), name, phase, Value::Null);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn disabled_env_returns_none_and_creates_no_file() {
        let path = std::env::temp_dir().join(format!(
            "fc_perf_trace_disabled_{}.jsonl",
            std::process::id()
        ));
        let _ = fs::remove_file(&path);
        let path_str = path.to_string_lossy().to_string();

        assert!(TraceSink::from_env_values(None, Some(&path_str)).is_none());
        assert!(TraceSink::from_env_values(Some("0"), Some(&path_str)).is_none());
        assert!(TraceSink::from_env_values(Some("false"), Some(&path_str)).is_none());
        assert!(!path.exists());
    }

    #[test]
    fn enabled_sink_writes_valid_jsonl_with_required_fields() {
        let path = std::env::temp_dir().join(format!(
            "fc_perf_trace_enabled_{}.jsonl",
            std::process::id()
        ));
        let _ = fs::remove_file(&path);
        let file = std::fs::File::create(&path).unwrap();
        let sink = TraceSink::from_file(file);
        sink.write_record("compile.cli_exec", "compile", 12345, json!({ "ok": true }));
        drop(sink);

        let content = fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 1);
        let parsed: Value = serde_json::from_str(lines[0]).unwrap();
        assert!(parsed.get("ts_ms").and_then(Value::as_f64).is_some());
        assert_eq!(
            parsed.get("span").and_then(Value::as_str),
            Some("compile.cli_exec")
        );
        assert_eq!(parsed.get("phase").and_then(Value::as_str), Some("compile"));
        assert_eq!(parsed.get("dur_us").and_then(Value::as_u64), Some(12345));
        assert_eq!(
            parsed
                .get("meta")
                .and_then(|m| m.get("ok"))
                .and_then(Value::as_bool),
            Some(true)
        );
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn from_env_values_writes_jsonl_to_target_file() {
        let path = std::env::temp_dir().join(format!(
            "fc_perf_trace_env_file_{}.jsonl",
            std::process::id()
        ));
        let _ = fs::remove_file(&path);
        let path_str = path.to_string_lossy().to_string();
        let sink = TraceSink::from_env_values(Some("1"), Some(&path_str)).unwrap();
        sink.write_record("boards.get_default", "startup", 420, json!({ "hit": true }));
        drop(sink);

        let parsed: Value =
            serde_json::from_str(fs::read_to_string(&path).unwrap().trim()).unwrap();
        assert_eq!(
            parsed.get("span").and_then(Value::as_str),
            Some("boards.get_default")
        );
        assert!(!fs::read_to_string(&path).unwrap().contains("apiKey"));
        let _ = fs::remove_file(&path);
    }
}
