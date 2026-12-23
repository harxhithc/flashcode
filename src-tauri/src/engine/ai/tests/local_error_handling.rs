use super::super::*;
use super::{local_client, msg, write_http_response};

#[tokio::test]
async fn stalled_local_sse_stream_times_out_clearly_without_requeueing_prompt() {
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
        let (mut socket, _) = listener.accept().await.unwrap();
        request_count_srv.fetch_add(1, Ordering::SeqCst);
        let mut buf = [0u8; 4096];
        let _ = socket.read(&mut buf).await;
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        // Hold socket open past first_chunk_timeout without sending any tokens.
        tokio::time::sleep(Duration::from_millis(350)).await;
    });

    let client = local_client();
    let policy = providers::AiTimeoutPolicy {
        is_local: true,
        headers_timeout: Duration::from_millis(200),
        first_chunk_timeout: Duration::from_millis(120),
        chunk_idle_timeout: Duration::from_millis(120),
        non_stream_body_timeout: Duration::from_millis(200),
        total_request_ceiling: Duration::from_secs(2),
    };

    let err = providers::chat_completion_with_cancel_and_policy(
        AiChatHttpRequest {
            provider_id: "lmstudio".into(),
            base_url: format!("http://{addr}/v1"),
            model: "qwen3.5-4b".into(),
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
    .expect_err("expected clear timeout error on stalled local stream");

    assert!(
        err.to_ascii_lowercase().contains("timed out"),
        "expected descriptive timeout message, got: {err}"
    );
    assert_eq!(
        request_count.load(Ordering::SeqCst),
        1,
        "local timeout should not blindly re-queue the prompt multiple times"
    );
    server.await.unwrap();
}

#[tokio::test]
async fn local_errors_fast_fail_without_retries() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_srv = Arc::clone(&hits);

    let server = tokio::spawn(async move {
        if let Ok((mut socket, _)) = listener.accept().await {
            hits_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await;
            let body = r#"{"error":{"message":"No models loaded. Please load a model."}}"#;
            write_http_response(&mut socket, "400 Bad Request", "application/json", body).await;
        }
    });

    let client = crate::engine::http::build_local_http_client();
    let err = providers::chat_completion_with_client(
        AiChatHttpRequest {
            provider_id: "lmstudio".into(),
            base_url: format!("http://{addr}/v1"),
            model: "qwen3.5-4b".into(),
            messages: vec![msg("user", "hi")],
            ..Default::default()
        },
        None,
        &client,
    )
    .await
    .expect_err("expected fast-fail error on no models loaded");

    assert!(err.contains("No model is currently loaded in LM Studio"));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    server.await.unwrap();
}

#[tokio::test]
async fn provider_quirks_cache_recovers_from_thinking_level_minimal_400() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    providers::clear_provider_quirks_cache();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let reqs = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let hits = Arc::new(AtomicUsize::new(0));
    let reqs_srv = Arc::clone(&reqs);
    let hits_srv = Arc::clone(&hits);

    let server = tokio::spawn(async move {
        for _ in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let hit = hits_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 8192];
            let n = socket.read(&mut buf).await.unwrap();
            let raw = String::from_utf8_lossy(&buf[..n]);
            if let Some((_, body_str)) = raw.split_once("\r\n\r\n") {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(body_str.trim()) {
                    reqs_srv.lock().unwrap().push(json);
                }
            }
            let (status, resp_body) = if hit == 0 {
                (
                    "400 Bad Request",
                    r#"{"error":{"message":"Thinking level MINIMAL is not supported for this model. Please retry with other thinking level."}}"#,
                )
            } else {
                (
                    "200 OK",
                    r#"{"choices":[{"message":{"content":"Recovered without reasoning_effort"}}]}"#,
                )
            };
            write_http_response(&mut socket, status, "application/json", resp_body).await;
        }
    });

    let client = reqwest::Client::new();
    let res = providers::chat_completion_with_client(
        AiChatHttpRequest {
            provider_id: "gemini".into(),
            base_url: format!("http://{addr}/v1beta/openai"),
            model: "gemini-3.8-flash".into(),
            messages: vec![msg("user", "hi")],
            thinking_mode: Some("low".into()),
            ..Default::default()
        },
        None,
        &client,
    )
    .await
    .expect("expected quirk recovery on thinking level 400");

    assert_eq!(res.reply, "Recovered without reasoning_effort");
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    {
        let captured = reqs.lock().unwrap();
        assert_eq!(captured[0]["reasoning_effort"], "low");
        assert!(captured[1].get("reasoning_effort").is_none());
    }
    server.await.unwrap();
}

#[test]
fn extract_provider_error_summary_unwraps_gemini_array_errors() {
    let raw = r#"[{
        "error": {
            "code": 400,
            "message": "Function call is missing a thought_signature in functionCall parts.",
            "status": "INVALID_ARGUMENT"
        }
    }]"#;
    let (summary, _code) = providers::extract_provider_error_summary(400, raw);
    assert_eq!(
        summary,
        "HTTP 400: Function call is missing a thought_signature in functionCall parts."
    );
}
