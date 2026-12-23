use std::time::Duration;

use super::endpoints::is_local_ai_provider;

pub const MAX_AI_RETRIES: usize = 3;
const DEFAULT_BACKOFF_MS: [u64; MAX_AI_RETRIES] = [1500, 3500, 7000];
const MAX_RETRY_DELAY_MS: u64 = 12_000;
const MIN_RETRY_DELAY_MS: u64 = 500;
pub(super) const MAX_TOKEN_SHRINK_RETRIES: usize = 3;
pub fn is_retryable_http_status(status: u16) -> bool {
    matches!(status, 408 | 429 | 500 | 502 | 503 | 504)
}

/// Detects non-transient account/daily quota exhaustion on HTTP 429 so we skip
/// doomed backoff retries on the same key and fail over (or surface the quota UI) immediately.
pub fn is_hard_quota_exhausted_error(status_code: u16, raw_body: &str) -> bool {
    if status_code != 429 {
        return false;
    }
    let lower = raw_body.to_ascii_lowercase();
    lower.contains("exceeded your current quota")
        || lower.contains("insufficient_quota")
        || lower.contains("quota exceeded for quota metric")
        || lower.contains("daily limit")
        || lower.contains("requests per day")
        || lower.contains("free_tier_requests")
        || lower.contains("perday")
        || lower.contains("check your plan and billing")
}
/// Detects provider payload/TPM overflow errors such as Groq's HTTP 413
/// "Request too large ... tokens per minute (TPM): Limit 8000, Requested 8246".
pub fn is_request_too_large_error(status_code: u16, raw_body: &str) -> bool {
    if status_code == 413 {
        return true;
    }
    let lower = raw_body.to_ascii_lowercase();
    lower.contains("request too large")
        || lower.contains("request exceeds")
        || lower.contains("tokens per minute")
        || lower.contains("\"tpm\"")
        || lower.contains(" tpm")
        || lower.contains("context_length_exceeded")
        || lower.contains("maximum context length")
        || lower.contains("n_ctx")
        || lower.contains("exceeds the available context size")
}
struct ByteCounter(usize);

impl std::io::Write for ByteCounter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Scales the per-request timeout with the serialized payload so multi-image
/// vision turns and large datasheet contexts are not cut off by a fixed 45 s
/// limit while small text requests still fail fast.
pub fn request_timeout_for_body(body: &serde_json::Value) -> Duration {
    let mut counter = ByteCounter(0);
    let _ = serde_json::to_writer(&mut counter, body);
    let bytes = counter.0;
    if bytes > 2 * 1024 * 1024 {
        Duration::from_secs(120)
    } else if bytes > 512 * 1024 {
        Duration::from_secs(90)
    } else {
        Duration::from_secs(45)
    }
}
/// Phase-aware timeout configuration for AI chat requests.
/// Separates initial response headers, pre-first-token prompt processing,
/// inter-chunk stream idle gaps, and total stream ceiling so local LLMs and
/// long streaming generations are not aborted mid-flight by a short total timeout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AiTimeoutPolicy {
    pub is_local: bool,
    pub headers_timeout: Duration,
    pub first_chunk_timeout: Duration,
    pub chunk_idle_timeout: Duration,
    pub non_stream_body_timeout: Duration,
    pub total_request_ceiling: Duration,
}
/// Resolves phase-aware timeouts from provider locality and request payload size.
pub fn resolve_ai_timeout_policy(
    provider_id: &str,
    base_url: &str,
    body: &serde_json::Value,
) -> AiTimeoutPolicy {
    let is_local = is_local_ai_provider(provider_id, base_url);
    let base_timeout = request_timeout_for_body(body);
    if is_local {
        AiTimeoutPolicy {
            is_local: true,
            headers_timeout: Duration::from_secs(600),
            first_chunk_timeout: Duration::from_secs(600),
            chunk_idle_timeout: Duration::from_secs(180),
            non_stream_body_timeout: Duration::from_secs(600),
            total_request_ceiling: Duration::from_secs(1800),
        }
    } else {
        AiTimeoutPolicy {
            is_local: false,
            headers_timeout: base_timeout,
            first_chunk_timeout: base_timeout.max(Duration::from_secs(90)),
            chunk_idle_timeout: Duration::from_secs(60),
            non_stream_body_timeout: base_timeout.max(Duration::from_secs(90)),
            total_request_ceiling: Duration::from_secs(360),
        }
    }
}
/// Parses an HTTP `Retry-After` delta-seconds header clamped to `[500ms..12s]`.
pub fn parse_retry_after_ms(header_val: Option<&str>) -> Option<u64> {
    let raw = header_val?.trim();
    let secs = raw.parse::<f64>().ok()?;
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    let ms = (secs * 1000.0).round() as u64;
    Some(ms.clamp(MIN_RETRY_DELAY_MS, MAX_RETRY_DELAY_MS))
}
/// Computes backoff wait duration before retry `attempt` (`0`-indexed).
pub fn compute_retry_delay_ms(
    attempt: usize,
    retry_after_ms: Option<u64>,
    status: Option<u16>,
) -> u64 {
    if let Some(hint) = retry_after_ms {
        return hint.clamp(MIN_RETRY_DELAY_MS, MAX_RETRY_DELAY_MS);
    }
    let base = DEFAULT_BACKOFF_MS
        .get(attempt)
        .copied()
        .unwrap_or(*DEFAULT_BACKOFF_MS.last().unwrap_or(&7000));
    if status == Some(429) {
        (base + 500).min(MAX_RETRY_DELAY_MS)
    } else {
        base
    }
}
