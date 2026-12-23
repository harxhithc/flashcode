use super::super::*;
use super::{local_client, msg, spawn_mock_http_once};

#[tokio::test]
async fn sse_streaming_accumulates_openai_gemini_sig_and_anthropic_tool_deltas() {
    // 1. Gemini OpenAI-compat SSE with chunked arguments and thought_signature
    {
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Checking \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"RadioLib.\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"gem_sse_1\",\"type\":\"function\",\"extra_content\":{\"google\":{\"thought_signature\":\"sig_sse_xyz\"}},\"function\":{\"name\":\"apply_patch\",\"arguments\":\"{\\\"path\\\":\\\"radio\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"_manager.cpp\\\"}\"}}]}}]}\n\n",
            "data: [DONE]\n\n"
        );
        let (addr, server) = spawn_mock_http_once("200 OK", "text/event-stream", sse).await;

        let client = local_client();
        let res = providers::chat_completion_with_client(
            AiChatHttpRequest {
                provider_id: "gemini".into(),
                base_url: format!("http://{addr}/v1beta/openai"),
                model: "gemini-3.8-flash".into(),
                api_key: Some("test-key".into()),
                messages: vec![msg("user", "Fix SX1278")],
                temperature: Some(0.2),
                max_tokens: Some(2048),
                enable_tools: Some(true),
                reasoning_effort: Some("low".into()),
                stream: Some(true),
                ..Default::default()
            },
            None,
            &client,
        )
        .await
        .expect("Gemini SSE stream should parse cleanly");

        assert_eq!(res.reply, "Checking RadioLib.");
        let calls = res.tool_calls.unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].id, "gem_sse_1");
        assert_eq!(calls[0].name, "apply_patch");
        assert_eq!(calls[0].arguments["path"], "radio_manager.cpp");
        assert_eq!(
            calls[0].extra_content.as_ref().unwrap()["google"]["thought_signature"],
            "sig_sse_xyz"
        );
        server.await.unwrap();
    }

    // 2. Anthropic SSE with text_delta and input_json_delta
    {
        let sse = concat!(
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Reading header.\"}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_sse_1\",\"name\":\"read_file\",\"input\":{}}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"\\\"sketch.ino\\\"}\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        let (addr, server) = spawn_mock_http_once("200 OK", "text/event-stream", sse).await;

        let client = local_client();
        let res = providers::chat_completion_with_client(
            AiChatHttpRequest {
                provider_id: "claude".into(),
                base_url: format!("http://{addr}/v1"),
                model: "claude-3-7-sonnet-latest".into(),
                api_key: Some("test-key".into()),
                messages: vec![msg("user", "Read sketch.ino")],
                temperature: Some(0.2),
                max_tokens: Some(2048),
                enable_tools: Some(true),
                stream: Some(true),
                ..Default::default()
            },
            None,
            &client,
        )
        .await
        .expect("Anthropic SSE stream should parse cleanly");

        assert_eq!(res.reply, "Reading header.");
        let calls = res.tool_calls.unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].id, "tu_sse_1");
        assert_eq!(calls[0].name, "read_file");
        assert_eq!(calls[0].arguments["path"], "sketch.ino");
        server.await.unwrap();
    }
}

#[tokio::test]
async fn parses_token_usage_for_openai_gemini_cached_and_anthropic_sse() {
    // 1. Direct JSON parsing for OpenAI and Gemini cached tokens
    let openai_json = serde_json::json!({
        "choices": [{ "message": { "content": "ok", "tool_calls": null } }],
        "usage": {
            "prompt_tokens": 120,
            "completion_tokens": 45,
            "total_tokens": 165
        }
    });
    let (_r, _c, oai_usage) =
        providers::parse_provider_chat_response_with_usage(&openai_json, false, false);
    assert_eq!(
        oai_usage,
        Some(AiTokenUsage {
            prompt_tokens: 120,
            completion_tokens: 45,
            total_tokens: 165,
            cached_tokens: None,
            cache_creation_tokens: None,
        })
    );

    let gemini_json = serde_json::json!({
        "choices": [{ "message": { "content": "cached ok", "tool_calls": null } }],
        "usage": {
            "prompt_tokens": 500,
            "completion_tokens": 60,
            "total_tokens": 560,
            "prompt_tokens_details": { "cached_tokens": 384 }
        }
    });
    let (_r, _c, gem_usage) =
        providers::parse_provider_chat_response_with_usage(&gemini_json, false, false);
    assert_eq!(
        gem_usage,
        Some(AiTokenUsage {
            prompt_tokens: 500,
            completion_tokens: 60,
            total_tokens: 560,
            cached_tokens: Some(384),
            cache_creation_tokens: None,
        })
    );

    // 2. OpenAI/Gemini SSE final usage chunk with empty choices array
    {
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":300,\"completion_tokens\":25,\"total_tokens\":325,\"prompt_tokens_details\":{\"cached_tokens\":200}}}\n\n",
            "data: [DONE]\n\n"
        );
        let (addr, server) = spawn_mock_http_once("200 OK", "text/event-stream", sse).await;

        let client = local_client();
        let res = providers::chat_completion_with_client(
            AiChatHttpRequest {
                provider_id: "gemini".into(),
                base_url: format!("http://{addr}/v1beta/openai"),
                model: "gemini-2.5-flash".into(),
                api_key: Some("test-key".into()),
                messages: vec![msg("user", "Hi")],
                stream: Some(true),
                ..Default::default()
            },
            None,
            &client,
        )
        .await
        .unwrap();

        assert_eq!(res.reply, "Hello");
        assert_eq!(
            res.usage,
            Some(AiTokenUsage {
                prompt_tokens: 300,
                completion_tokens: 25,
                total_tokens: 325,
                cached_tokens: Some(200),
                cache_creation_tokens: None,
            })
        );
        server.await.unwrap();
    }

    // 3. Anthropic SSE message_start + message_delta usage with cache_read_input_tokens
    {
        let sse = concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":100,\"cache_creation_input_tokens\":150,\"cache_read_input_tokens\":900,\"output_tokens\":1}}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Done.\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":42}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        let (addr, server) = spawn_mock_http_once("200 OK", "text/event-stream", sse).await;

        let client = local_client();
        let res = providers::chat_completion_with_client(
            AiChatHttpRequest {
                provider_id: "anthropic".into(),
                base_url: format!("http://{addr}/v1"),
                model: "claude-sonnet-4-20250514".into(),
                api_key: Some("test-key".into()),
                messages: vec![msg("user", "Hi")],
                stream: Some(true),
                ..Default::default()
            },
            None,
            &client,
        )
        .await
        .unwrap();

        assert_eq!(res.reply, "Done.");
        assert_eq!(
            res.usage,
            Some(AiTokenUsage {
                prompt_tokens: 1150,
                completion_tokens: 42,
                total_tokens: 1192,
                cached_tokens: Some(900),
                cache_creation_tokens: Some(150),
            })
        );
        server.await.unwrap();
    }
}

#[tokio::test]
async fn sse_streaming_emits_reasoning_and_filters_cross_chunk_think_tags() {
    use std::sync::{Arc, Mutex};

    // Intentionally use text/plain to also verify SSE fallback sniffing,
    // emit reasoning_content, and split <think> / </think> across chunks.
    let sse = concat!(
        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"pre-thought\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"<th\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"ink>hidden\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\" plan</th\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"ink>Final answer\"}}]}\n\n",
        "data: [DONE]\n\n"
    );
    let (addr, server) = spawn_mock_http_once("200 OK", "text/plain", sse).await;

    let events: Arc<Mutex<Vec<providers::AiStreamDeltaEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let events_sink = Arc::clone(&events);
    let sink = move |ev: providers::AiStreamDeltaEvent| {
        events_sink.lock().unwrap().push(ev);
    };

    let client = crate::engine::http::build_local_http_client();
    let res = providers::chat_completion_with_cancel_and_policy_with_sink(
        AiChatHttpRequest {
            provider_id: "lmstudio".into(),
            base_url: format!("http://{addr}/v1"),
            model: "qwen3.5-4b".into(),
            messages: vec![msg("user", "hi")],
            stream: Some(true),
            ..Default::default()
        },
        None,
        Some(&sink),
        &client,
        None,
        None,
        None,
    )
    .await
    .expect("SSE fallback + think tag stream should succeed");

    assert_eq!(res.reply, "Final answer");
    server.await.unwrap();

    let captured = events.lock().unwrap();
    assert!(
        captured
            .iter()
            .any(|e| e.turn_start && e.phase.as_deref() == Some("prompt_processing")),
        "expected prompt_processing turn_start event"
    );
    let combined_reasoning: String = captured
        .iter()
        .filter_map(|e| e.reasoning_delta.as_deref())
        .collect();
    assert_eq!(combined_reasoning, "pre-thoughthidden plan");
    let combined_visible: String = captured.iter().map(|e| e.delta.as_str()).collect();
    assert_eq!(combined_visible, "Final answer");
    assert!(!combined_visible.contains("<think>"));
    assert!(!combined_visible.contains("</think>"));
}
