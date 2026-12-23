use super::super::providers::{
    compute_retry_delay_ms, estimate_prompt_tokens_from_body, estimate_request_tokens_from_body,
    fit_request_to_rate_limit, is_hard_quota_exhausted_error, is_request_too_large_error,
    is_retryable_http_status, parse_retry_after_ms, request_timeout_for_body,
    shrink_request_for_token_limit,
};
use super::super::*;
use super::{local_client, msg, write_http_response};

#[test]
fn identifies_retryable_rpm_and_transient_statuses() {
    for code in [408, 429, 500, 502, 503, 504] {
        assert!(is_retryable_http_status(code), "status {code} should retry");
    }
    for code in [400, 401, 403, 404, 422] {
        assert!(
            !is_retryable_http_status(code),
            "status {code} should not retry"
        );
    }
}

#[test]
fn identifies_http_413_and_tpm_overflow_errors() {
    let groq_413 = r#"Request too large for model openai/gpt-oss-120b in organization org_123 on tokens per minute (TPM): Limit 8000, Requested 8246"#;
    assert!(is_request_too_large_error(413, groq_413));
    assert!(is_request_too_large_error(400, groq_413));
    assert!(is_request_too_large_error(400, "context_length_exceeded"));
    assert!(!is_request_too_large_error(400, "invalid api key"));
    assert!(!is_request_too_large_error(400, "tool call schema invalid"));
}

#[test]
fn free_fast_fit_shrinks_oversized_groq_request_under_tpm_budget() {
    let mut req = AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "openai/gpt-oss-120b".into(),
        api_key: None,
        messages: vec![
            msg("system", "You are Flash, an embedded systems agent."),
            msg("user", format!("Fix the sketch.\n{}", "x".repeat(20_000))),
        ],
        temperature: Some(0.2),
        max_tokens: Some(4096),
        enable_tools: Some(true),
        allowed_tools: Some(vec![
            "read_file".into(),
            "apply_patch".into(),
            "compile_active_sketch".into(),
        ]),
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    };
    let caps = resolve_provider_capabilities(
        "groq",
        "https://api.groq.com/openai/v1",
        "openai/gpt-oss-120b",
    );
    assert_eq!(caps.rate_limit_class, RateLimitClass::FreeFast);
    let changed = fit_request_to_rate_limit(&mut req, &caps);
    assert!(
        changed,
        "preflight should shrink an oversized free_fast request"
    );
    let (_, body) = serialize_provider_chat_payload(&req);
    let prompt = estimate_prompt_tokens_from_body(&body);
    let total = estimate_request_tokens_from_body(&body);
    assert!(
        prompt < 8_000,
        "prompt tokens {prompt} should be under TPM limit"
    );
    assert!(
        total <= 8_000,
        "request tokens {total} should be under TPM limit"
    );

    // Shrinking oversized history via 413 recovery lowers tokens even when max_tokens is already small.
    let before = estimate_request_tokens_from_body(&body);
    assert!(shrink_request_for_token_limit(&mut req));
    let (_, next_body) = serialize_provider_chat_payload(&req);
    assert!(estimate_request_tokens_from_body(&next_body) < before);
}

#[test]
fn parses_retry_after_and_clamps_bounds() {
    assert_eq!(parse_retry_after_ms(Some("2")), Some(2000));
    assert_eq!(parse_retry_after_ms(Some("0.2")), Some(500));
    assert_eq!(parse_retry_after_ms(Some("90")), Some(12000));
    assert_eq!(parse_retry_after_ms(Some("invalid")), None);
    assert_eq!(parse_retry_after_ms(None), None);
}

#[test]
fn computes_bounded_backoff_with_and_without_header() {
    assert_eq!(compute_retry_delay_ms(0, Some(4500), Some(429)), 4500);
    assert_eq!(compute_retry_delay_ms(0, None, Some(429)), 2000);
    assert_eq!(compute_retry_delay_ms(1, None, Some(503)), 3500);
    assert_eq!(compute_retry_delay_ms(2, None, None), 7000);
}

#[test]
fn request_timeout_scales_with_multi_image_payload_size() {
    use std::time::Duration;
    let small = serde_json::json!({ "messages": [{ "content": "hello" }] });
    assert_eq!(request_timeout_for_body(&small), Duration::from_secs(45));

    let medium = serde_json::json!({ "blob": "A".repeat(600 * 1024) });
    assert_eq!(request_timeout_for_body(&medium), Duration::from_secs(90));

    let large = serde_json::json!({ "blob": "A".repeat(3 * 1024 * 1024) });
    assert_eq!(request_timeout_for_body(&large), Duration::from_secs(120));
}

#[tokio::test]
async fn chat_completion_with_cancel_aborts_immediately_during_retry_backoff() {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::Notify;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let request_seen = Arc::new(Notify::new());
    let request_seen_srv = Arc::clone(&request_seen);

    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 4096];
        let _ = socket.read(&mut buf).await;
        let body = r#"{"error":{"message":"rate limited"}}"#;
        let http = format!(
            "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 10\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        socket.write_all(http.as_bytes()).await.unwrap();
        request_seen_srv.notify_one();
    });

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_notify = Arc::new(Notify::new());
    let flag_clone = Arc::clone(&cancel_flag);
    let notify_clone = Arc::clone(&cancel_notify);

    tokio::spawn(async move {
        request_seen.notified().await;
        tokio::time::sleep(Duration::from_millis(30)).await;
        flag_clone.store(true, Ordering::SeqCst);
        notify_clone.notify_waiters();
    });

    let client = local_client();
    let start = Instant::now();
    let err = providers::chat_completion_with_cancel(
        AiChatHttpRequest {
            provider_id: "openai".into(),
            base_url: format!("http://{addr}/v1"),
            model: "gpt-4o".into(),
            api_key: Some("test-key".into()),
            messages: vec![msg("user", "Hello")],
            ..Default::default()
        },
        None,
        &client,
        Some(cancel_flag),
        Some(cancel_notify),
    )
    .await
    .expect_err("expected immediate cancellation error");

    let elapsed = start.elapsed();
    assert_eq!(err, "Aborted by user.");
    assert!(
        elapsed < Duration::from_secs(2),
        "cancellation should abort retry backoff immediately, took {:?}",
        elapsed
    );
    server.await.unwrap();
}

#[test]
fn timeout_policy_separates_local_inference_from_cloud_providers() {
    use std::time::Duration;

    let small_body = serde_json::json!({ "messages": [{ "role": "user", "content": "hi" }] });

    let lmstudio =
        providers::resolve_ai_timeout_policy("lmstudio", "http://localhost:1234/v1", &small_body);
    assert!(lmstudio.is_local);
    assert_eq!(lmstudio.headers_timeout, Duration::from_secs(600));
    assert_eq!(lmstudio.first_chunk_timeout, Duration::from_secs(600));
    assert_eq!(lmstudio.chunk_idle_timeout, Duration::from_secs(180));
    assert_eq!(lmstudio.total_request_ceiling, Duration::from_secs(1800));

    let loopback_custom =
        providers::resolve_ai_timeout_policy("openai", "http://127.0.0.1:8080/v1", &small_body);
    assert!(loopback_custom.is_local);

    let cloud =
        providers::resolve_ai_timeout_policy("groq", "https://api.groq.com/openai/v1", &small_body);
    assert!(!cloud.is_local);
    assert_eq!(cloud.headers_timeout, Duration::from_secs(45));
    assert_eq!(cloud.first_chunk_timeout, Duration::from_secs(90));
    assert_eq!(cloud.chunk_idle_timeout, Duration::from_secs(60));
    assert_eq!(cloud.total_request_ceiling, Duration::from_secs(360));
}

#[tokio::test]
async fn sse_stream_survives_slow_prompt_processing_and_resets_idle_timeout_per_chunk() {
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 4096];
        let _ = socket.read(&mut buf).await;

        // Immediately send HTTP 200 SSE headers, then pause 260ms (longer than chunk_idle_timeout=180ms,
        // but within first_chunk_timeout=600ms) to simulate LM Studio prompt processing.
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(260)).await;

        // Stream tokens across 3 chunks spaced 100ms apart (total > 560ms > chunk_idle_timeout,
        // proving each chunk resets the idle deadline).
        let chunks = [
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"world!\"}}]}\n\n",
            "data: [DONE]\n\n",
        ];
        for c in chunks {
            socket.write_all(c.as_bytes()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    });

    let client = local_client();
    let policy = providers::AiTimeoutPolicy {
        is_local: true,
        headers_timeout: Duration::from_millis(400),
        first_chunk_timeout: Duration::from_millis(600),
        chunk_idle_timeout: Duration::from_millis(180),
        non_stream_body_timeout: Duration::from_millis(600),
        total_request_ceiling: Duration::from_secs(5),
    };

    let res = providers::chat_completion_with_cancel_and_policy(
        AiChatHttpRequest {
            provider_id: "lmstudio".into(),
            base_url: format!("http://{addr}/v1"),
            model: "qwen3.5-4b".into(),
            messages: vec![msg("user", "hi")],
            temperature: Some(0.2),
            max_tokens: Some(256),
            enable_tools: Some(false),
            stream: Some(true),
            ..Default::default()
        },
        None,
        &client,
        None,
        None,
        Some(policy),
    )
    .await
    .expect("slow local prompt processing + multi-chunk SSE stream should succeed");

    assert_eq!(res.reply, "Hello world!");
    server.await.unwrap();
}

#[tokio::test]
async fn cloud_stream_timeout_before_first_token_retries_and_recovers() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let request_count = Arc::new(AtomicUsize::new(0));
    let request_count_srv = Arc::clone(&request_count);

    let server = tokio::spawn(async move {
        for attempt in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            request_count_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await;
            if attempt == 0 {
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
                    .await
                    .unwrap();
                tokio::time::sleep(Duration::from_millis(250)).await;
            } else {
                let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"Recovered!\"}}]}\n\ndata: [DONE]\n\n";
                write_http_response(&mut socket, "200 OK", "text/event-stream", sse).await;
            }
        }
    });

    let client = local_client();
    let policy = providers::AiTimeoutPolicy {
        is_local: false,
        headers_timeout: Duration::from_millis(200),
        first_chunk_timeout: Duration::from_millis(120),
        chunk_idle_timeout: Duration::from_millis(120),
        non_stream_body_timeout: Duration::from_millis(200),
        total_request_ceiling: Duration::from_secs(5),
    };

    let res = providers::chat_completion_with_cancel_and_policy(
        AiChatHttpRequest {
            provider_id: "openai".into(),
            base_url: format!("http://{addr}/v1"),
            model: "gpt-4o".into(),
            api_key: Some("test-key".into()),
            messages: vec![msg("user", "hi")],
            max_tokens: Some(256),
            enable_tools: Some(false),
            stream: Some(true),
            ..Default::default()
        },
        None,
        &client,
        None,
        None,
        Some(policy),
    )
    .await
    .expect("cloud stream timeout before first token should retry and recover");

    assert_eq!(res.reply, "Recovered!");
    assert_eq!(request_count.load(Ordering::SeqCst), 2);
    server.await.unwrap();
}

#[test]
fn identifies_hard_quota_exhaustion_distinct_from_transient_rpm_429() {
    assert!(is_hard_quota_exhausted_error(
        429,
        r#"{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota, please check your plan and billing details."}}"#
    ));
    assert!(is_hard_quota_exhausted_error(
        429,
        r#"Quota exceeded for quota metric 'GenerateContentRequestsPerDay'"#
    ));
    assert!(!is_hard_quota_exhausted_error(
        429,
        r#"{"error":{"message":"rate limit exceeded, retry in 2s"}}"#
    ));
    assert!(!is_hard_quota_exhausted_error(
        503,
        "exceeded your current quota"
    ));
}

#[tokio::test]
async fn hard_quota_429_fails_fast_without_retry_on_single_key() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let request_count = Arc::new(AtomicUsize::new(0));
    let request_count_srv = Arc::clone(&request_count);

    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        request_count_srv.fetch_add(1, Ordering::SeqCst);
        let mut buf = [0u8; 4096];
        let _ = socket.read(&mut buf).await;
        let body = r#"{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota, please check your plan and billing details."}}"#;
        let http = format!(
            "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        socket.write_all(http.as_bytes()).await.unwrap();
    });

    let client = local_client();
    let err = providers::chat_completion_with_cancel(
        AiChatHttpRequest {
            provider_id: "gemini".into(),
            base_url: format!("http://{addr}/v1beta/openai"),
            model: "gemini-3.8-flash".into(),
            api_key: Some("test-key".into()),
            messages: vec![msg("user", "Fix error")],
            ..Default::default()
        },
        None,
        &client,
        None,
        None,
    )
    .await
    .expect_err("expected immediate hard-quota error");

    assert!(err.to_ascii_lowercase().contains("quota"));
    assert_eq!(request_count.load(Ordering::SeqCst), 1);
    server.await.unwrap();
}
