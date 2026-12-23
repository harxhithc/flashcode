use super::super::*;
use super::{msg, read_http_json_body, write_http_response};

#[test]
fn lmstudio_active_model_parser_prefers_non_embedding_and_validates_local_model() {
    let payload = serde_json::json!({
        "object": "list",
        "data": [
            { "id": "text-embedding-nomic-embed-text-v1.5" },
            { "id": "qwen2.5-coder-7b-instruct" }
        ]
    });
    assert_eq!(
        providers::parse_lmstudio_loaded_model(&payload),
        Some("qwen2.5-coder-7b-instruct".to_string())
    );

    let empty_payload = serde_json::json!({ "object": "list", "data": [] });
    assert_eq!(providers::parse_lmstudio_loaded_model(&empty_payload), None);

    let req = AiChatHttpRequest {
        provider_id: "lmstudio".into(),
        base_url: "http://localhost:1234/v1".into(),
        model: "local-model".into(),
        messages: vec![msg("user", "Blink LED on pin 13")],
        max_tokens: Some(1024),
        enable_tools: Some(true),
        ..Default::default()
    };
    let caps = resolve_provider_capabilities(&req.provider_id, &req.base_url, &req.model);
    let (_url, body) = serialize_provider_chat_payload(&req);
    validate_provider_payload(&req, &caps, &body).unwrap();
    assert_eq!(body["model"], "local-model");
}

#[tokio::test]
async fn provider_quirks_cache_downgrades_400_and_persists_across_turns() {
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen_bodies);

    let server = tokio::spawn(async move {
        // Expect 3 HTTP requests across 2 turns:
        // Req 0 (Turn 1, pass 1): has chat_template_kwargs + stream_options -> 400 rejecting chat_template_kwargs
        // Req 1 (Turn 1, pass 2): chat_template_kwargs stripped -> 200 OK
        // Req 2 (Turn 2, pass 1): cache hit -> chat_template_kwargs stripped pre-flight -> 200 OK
        for idx in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            if let Some(val) = read_http_json_body(&mut socket).await {
                seen_clone.lock().unwrap().push(val);
            }

            let (status, body) = if idx == 0 {
                (
                    "400 Bad Request",
                    r#"{"error":{"message":"Extra inputs are not permitted: chat_template_kwargs"}}"#,
                )
            } else {
                (
                    "200 OK",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n",
                )
            };
            let content_type = if idx == 0 {
                "application/json"
            } else {
                "text/event-stream"
            };
            write_http_response(&mut socket, status, content_type, body).await;
        }
    });

    let client = crate::engine::http::build_local_http_client();
    let req = AiChatHttpRequest {
        provider_id: "vllm".into(),
        base_url: format!("http://{addr}/v1"),
        model: "qwen3.5-4b".into(),
        messages: vec![msg("user", "hi")],
        thinking_mode: Some("off".into()),
        stream: Some(true),
        ..Default::default()
    };

    let res1 = providers::chat_completion_with_client(req.clone(), None, &client)
        .await
        .expect("turn 1 should auto-downgrade 400 quirk and succeed");
    assert_eq!(res1.reply, "OK");

    let res2 = providers::chat_completion_with_client(req, None, &client)
        .await
        .expect("turn 2 should omit rejected kwarg pre-flight");
    assert_eq!(res2.reply, "OK");
    server.await.unwrap();

    let bodies = seen_bodies.lock().unwrap();
    assert_eq!(bodies.len(), 3);
    assert!(bodies[0].get("chat_template_kwargs").is_some());
    assert!(bodies[1].get("chat_template_kwargs").is_none());
    assert!(bodies[2].get("chat_template_kwargs").is_none());
    assert_eq!(bodies[2]["reasoning_effort"], "none");
}

#[tokio::test]
async fn local_model_cache_singleflight_ttl_rich_probe_and_invalidation() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let v1_models_hits = Arc::new(AtomicUsize::new(0));
    let native_models_hits = Arc::new(AtomicUsize::new(0));
    let v1_hits_srv = Arc::clone(&v1_models_hits);
    let native_hits_srv = Arc::clone(&native_models_hits);

    let server = tokio::spawn(async move {
        // Expect 2 rounds of probes (initial singleflight + after invalidation):
        // Each round = GET /v1/models + GET /api/v1/models
        for _ in 0..4 {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let mut buf = [0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap_or(0);
            let req_line = String::from_utf8_lossy(&buf[..n]);
            let first_line = req_line.lines().next().unwrap_or("");
            if first_line.contains("GET /v1/models") {
                let hit = v1_hits_srv.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                let model_id = if hit == 0 { "qwen3.5-4b" } else { "qwen3.5-9b" };
                let body = serde_json::json!({
                    "object": "list",
                    "data": [{ "id": model_id }]
                })
                .to_string();
                write_http_response(&mut socket, "200 OK", "application/json", &body).await;
            } else if first_line.contains("GET /api/v1/models") {
                let hit = native_hits_srv.fetch_add(1, Ordering::SeqCst);
                let model_id = if hit == 0 { "qwen3.5-4b" } else { "qwen3.5-9b" };
                let body = serde_json::json!({
                    "models": [{
                        "type": "vlm",
                        "key": model_id,
                        "max_context_length": 65536,
                        "loaded_instances": [{
                            "id": model_id,
                            "config": { "context_length": 32768 }
                        }],
                        "capabilities": {
                            "vision": true,
                            "trained_for_tool_use": true
                        }
                    }]
                })
                .to_string();
                write_http_response(&mut socket, "200 OK", "application/json", &body).await;
            }
        }
    });

    let client = crate::engine::http::build_local_http_client();
    let base_url = format!("http://{addr}/v1");

    // 5 concurrent callers should coalesce into 1 GET /v1/models + 1 GET /api/v1/models
    let mut handles = Vec::new();
    for _ in 0..5 {
        let c = client.clone();
        let u = base_url.clone();
        handles.push(tokio::spawn(async move {
            providers::resolve_local_model_profile_cached(&c, "lmstudio", &u, None).await
        }));
    }
    for h in handles {
        let (snap, _cached) = h.await.unwrap();
        assert_eq!(snap.resolved_model.as_deref(), Some("qwen3.5-4b"));
        assert_eq!(snap.context_length, Some(32768));
        assert_eq!(snap.supports_vision, Some(true));
        assert_eq!(snap.supports_tools, Some(true));
    }
    assert_eq!(v1_models_hits.load(Ordering::SeqCst), 1);
    assert_eq!(native_models_hits.load(Ordering::SeqCst), 1);

    // Warm cache hit should make 0 HTTP calls
    let (warm_snap, warm_cached) =
        providers::resolve_local_model_profile_cached(&client, "lmstudio", &base_url, None).await;
    assert!(warm_cached);
    assert_eq!(warm_snap.resolved_model.as_deref(), Some("qwen3.5-4b"));
    assert_eq!(v1_models_hits.load(Ordering::SeqCst), 1);

    // Invalidate and re-probe
    providers::invalidate_local_model_cache(Some(&base_url));
    let (refreshed_snap, refreshed_cached) =
        providers::resolve_local_model_profile_cached(&client, "lmstudio", &base_url, None).await;
    assert!(!refreshed_cached);
    assert_eq!(refreshed_snap.resolved_model.as_deref(), Some("qwen3.5-9b"));
    assert_eq!(v1_models_hits.load(Ordering::SeqCst), 2);
    server.await.unwrap();
}

#[tokio::test]
async fn local_slot_coordinator_emits_queued_and_aborts_on_cancel() {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    };
    use std::time::{Duration, Instant};
    use tokio::sync::Notify;

    let endpoint = "http://127.0.0.1:59991/v1";
    let cancel_flag_none = None;
    let cancel_notify_none = None;
    let permit1 = providers::acquire_local_slot_with_cancel(
        endpoint,
        None,
        None,
        &cancel_flag_none,
        &cancel_notify_none,
    )
    .await
    .expect("first permit should succeed immediately");

    let events: Arc<Mutex<Vec<providers::AiStreamDeltaEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let events_sink = Arc::clone(&events);
    let sink = move |ev: providers::AiStreamDeltaEvent| {
        events_sink.lock().unwrap().push(ev);
    };

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_notify = Arc::new(Notify::new());
    let flag_trigger = Arc::clone(&cancel_flag);
    let notify_trigger = Arc::clone(&cancel_notify);

    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(280)).await;
        flag_trigger.store(true, Ordering::SeqCst);
        notify_trigger.notify_waiters();
    });

    let start = Instant::now();
    let err = providers::acquire_local_slot_with_cancel(
        endpoint,
        None,
        Some(&sink),
        &Some(cancel_flag),
        &Some(cancel_notify),
    )
    .await
    .expect_err("queued waiter should abort on cancel");

    assert_eq!(err, "Aborted by user.");
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(
        events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.phase.as_deref() == Some("queued")),
        "expected queued phase event after >200ms wait"
    );
    drop(permit1);
}

#[test]
fn parse_listed_models_payload_extracts_and_deduplicates_openrouter_models() {
    let payload = serde_json::json!({
        "data": [
            {
                "id": "anthropic/claude-sonnet-4",
                "name": "Anthropic: Claude Sonnet 4",
                "description": "Flagship coding model",
                "context_length": 200000
            },
            {
                "id": "anthropic/claude-sonnet-4",
                "name": "Duplicate"
            },
            {
                "id": "deepseek/deepseek-chat-v3-0324",
                "name": "DeepSeek V3",
                "context_length": 163840
            }
        ]
    });
    let models = providers::parse_listed_models_payload(&payload);
    assert_eq!(models.len(), 2);
    assert_eq!(models[0].id, "anthropic/claude-sonnet-4");
    assert_eq!(
        models[0].name.as_deref(),
        Some("Anthropic: Claude Sonnet 4")
    );
    assert_eq!(models[0].context_length, Some(200_000));
    assert_eq!(models[1].id, "deepseek/deepseek-chat-v3-0324");
}
