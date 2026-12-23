use super::super::*;
use super::{
    local_client, msg, read_http_json_body, tool_call_msg, tool_result_msg, write_http_response,
};

#[tokio::test]
async fn groq_gpt_oss_120b_completes_3_step_tool_loop_with_200_responses() {
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen_bodies);

    let server = tokio::spawn(async move {
        for step in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            if let Some(val) = read_http_json_body(&mut socket).await {
                // Assert Harmony invariant: every role=="tool" message MUST have a non-empty name
                let msgs = val["messages"].as_array().unwrap();
                for m in msgs {
                    if m["role"] == "tool" {
                        let name = m["name"].as_str().unwrap_or("");
                        assert!(
                            !name.is_empty(),
                            "Harmony invariant violated: tool result missing name in step {step}: {m}"
                        );
                    }
                }
                seen_clone.lock().unwrap().push(val);
            }

            let resp_body = match step {
                0 => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "call_1",
                                "type": "function",
                                "function": { "name": "read_file", "arguments": "{\"path\":\"radio_manager.cpp\"}" }
                            }]
                        }
                    }]
                }),
                1 => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "call_2",
                                "type": "function",
                                "function": { "name": "compile_active_sketch", "arguments": "{}" }
                            }]
                        }
                    }]
                }),
                _ => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": "RadioLib 8 migration fixed and verified.",
                            "tool_calls": null
                        }
                    }]
                }),
            }
            .to_string();

            write_http_response(&mut socket, "200 OK", "application/json", &resp_body).await;
        }
    });

    let mut transcript = vec![msg("user", "Fix RadioLib SX1278::begin")];
    let client = local_client();

    // Step 1
    let res1 = providers::chat_completion_with_client(
        AiChatHttpRequest {
            provider_id: "groq".into(),
            base_url: format!("http://{addr}/openai/v1"),
            model: "openai/gpt-oss-120b".into(),
            api_key: Some("test-key".into()),
            messages: transcript.clone(),
            temperature: Some(0.2),
            max_tokens: Some(512),
            enable_tools: Some(true),
            ..Default::default()
        },
        None,
        &client,
    )
    .await
    .unwrap();
    let tc1 = res1.tool_calls.unwrap();
    assert_eq!(tc1[0].name, "read_file");
    transcript.push(tool_call_msg(tc1.clone()));
    // Omit tool_name to prove backend resolves from tool_call_id
    transcript.push(tool_result_msg(
        &tc1[0].id,
        "int state = radio.begin();",
        None,
    ));

    // Step 2
    let res2 = providers::chat_completion_with_client(
        AiChatHttpRequest {
            provider_id: "groq".into(),
            base_url: format!("http://{addr}/openai/v1"),
            model: "openai/gpt-oss-120b".into(),
            api_key: Some("test-key".into()),
            messages: transcript.clone(),
            temperature: Some(0.2),
            max_tokens: Some(512),
            enable_tools: Some(true),
            ..Default::default()
        },
        None,
        &client,
    )
    .await
    .unwrap();
    let tc2 = res2.tool_calls.unwrap();
    assert_eq!(tc2[0].name, "compile_active_sketch");
    transcript.push(tool_call_msg(tc2.clone()));
    transcript.push(tool_result_msg(
        &tc2[0].id,
        r#"{"success":true}"#,
        Some("compile_active_sketch"),
    ));

    // Step 3
    let res3 = providers::chat_completion_with_client(
        AiChatHttpRequest {
            provider_id: "groq".into(),
            base_url: format!("http://{addr}/openai/v1"),
            model: "openai/gpt-oss-120b".into(),
            api_key: Some("test-key".into()),
            messages: transcript,
            temperature: Some(0.2),
            max_tokens: Some(512),
            enable_tools: Some(true),
            ..Default::default()
        },
        None,
        &client,
    )
    .await
    .unwrap();
    assert!(res3.tool_calls.is_none());
    assert!(res3.reply.contains("verified"));
    server.await.unwrap();

    let captured = seen_bodies.lock().unwrap();
    assert_eq!(captured.len(), 3);
    assert_eq!(captured[1]["messages"][2]["name"], "read_file");
    assert_eq!(captured[2]["messages"][2]["name"], "read_file");
    assert_eq!(captured[2]["messages"][4]["name"], "compile_active_sketch");
}

#[tokio::test]
async fn provider_matrix_mock_http_round_trip_completes_without_400s() {
    use tokio::net::TcpListener;

    let cases = [
        ("openai", "gpt-4o", false),
        ("claude", "claude-3-7-sonnet-latest", true),
        ("gemini", "gemini-2.5-flash", false),
        ("groq", "openai/gpt-oss-120b", false),
        ("ollama", "qwen2.5-coder:32b", false),
        ("vllm", "Qwen/Qwen2.5-Coder-32B-Instruct", false),
    ];

    for (provider_id, model, is_anthropic) in cases {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            if let Some(val) = read_http_json_body(&mut socket).await {
                if provider_id == "groq" || provider_id == "gemini" {
                    assert_eq!(val["messages"][2]["name"], "read_file");
                }
                if provider_id == "gemini" {
                    assert_eq!(
                        val["messages"][1]["tool_calls"][0]["extra_content"]["google"]
                            ["thought_signature"],
                        "skip_thought_signature_validator"
                    );
                } else if !is_anthropic && provider_id != "ollama" {
                    assert!(
                        val["messages"][1]["tool_calls"][0]
                            .get("extra_content")
                            .is_none(),
                        "unexpected extra_content for non-Gemini provider {provider_id}"
                    );
                }
                if is_anthropic {
                    assert_eq!(val["messages"][2]["role"], "user");
                    assert_eq!(val["messages"][2]["content"][0]["type"], "tool_result");
                }
            }

            let resp_body = if is_anthropic {
                serde_json::json!({
                    "content": [{
                        "type": "tool_use",
                        "id": "tu_next",
                        "name": "compile_active_sketch",
                        "input": {}
                    }]
                })
            } else {
                serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "call_next",
                                "type": "function",
                                "function": { "name": "compile_active_sketch", "arguments": "{}" }
                            }]
                        }
                    }]
                })
            }
            .to_string();

            write_http_response(&mut socket, "200 OK", "application/json", &resp_body).await;
        });

        let base_url = if provider_id == "gemini" {
            format!("http://{addr}/v1beta/openai")
        } else {
            format!("http://{addr}/v1")
        };

        let req = AiChatHttpRequest {
            provider_id: provider_id.into(),
            base_url,
            model: model.into(),
            api_key: Some("test-key".into()),
            messages: vec![
                msg("user", "Fix RadioLib"),
                tool_call_msg(vec![AiToolCall {
                    id: "call_1".into(),
                    name: "read_file".into(),
                    arguments: serde_json::json!({ "path": "main.ino" }),
                    extra_content: None,
                }]),
                tool_result_msg("call_1", "void setup(){}", None),
            ],
            temperature: Some(0.2),
            max_tokens: Some(512),
            enable_tools: Some(true),
            ..Default::default()
        };

        let client = local_client();
        let res = providers::chat_completion_with_client(req, None, &client)
            .await
            .unwrap_or_else(|e| panic!("Provider {provider_id} failed round-trip: {e}"));
        let calls = res.tool_calls.unwrap();
        assert_eq!(calls[0].name, "compile_active_sketch");
        server.await.unwrap();
    }
}
