use super::super::*;

#[test]
fn tool_history_round_trips_and_validates_across_all_six_providers() {
    let base_messages = vec![
        AiChatMessage {
            role: "system".into(),
            content: "Embedded assistant".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "user".into(),
            content: "Fix SX1278::begin".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "assistant".into(),
            content: String::new(),
            images: None,
            tool_calls: Some(vec![
                AiToolCall {
                    id: "call_1".into(),
                    name: "read_file".into(),
                    arguments: serde_json::json!({ "path": "radio_manager.cpp" }),
                    extra_content: None,
                },
                AiToolCall {
                    id: "call_2".into(),
                    name: "find_symbol".into(),
                    arguments: serde_json::json!({ "symbol": "SX1278::begin" }),
                    extra_content: None,
                },
            ]),
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r#"{"ok":true,"summary":"Read radio_manager.cpp"}"#.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("call_1".into()),
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r#"{"ok":true,"summary":"Found SX1278::begin"}"#.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("call_2".into()),
            tool_name: Some("find_symbol".into()),
        },
        AiChatMessage {
            role: "user".into(),
            content: "[PINNED_REPAIR_CONTEXT] Apply patch now.".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
    ];

    let providers = [
        ("openai", "https://api.openai.com/v1", "gpt-4o"),
        (
            "claude",
            "https://api.anthropic.com/v1",
            "claude-3-7-sonnet-latest",
        ),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
        ),
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
        ),
        ("ollama", "http://localhost:11434/v1", "qwen2.5-coder:32b"),
        (
            "vllm",
            "http://127.0.0.1:8000/v1",
            "Qwen/Qwen2.5-Coder-32B-Instruct",
        ),
    ];

    for (provider_id, base_url, model) in providers {
        let mut msgs = base_messages.clone();
        providers::sanitize_agent_transcript(&mut msgs);
        let req = AiChatHttpRequest {
            provider_id: provider_id.into(),
            base_url: base_url.into(),
            model: model.into(),
            api_key: None,
            messages: msgs,
            temperature: Some(0.2),
            max_tokens: Some(4096),
            enable_tools: Some(true),
            allowed_tools: None,
            reasoning_effort: None,
            thinking_mode: None,
            stream: None,
            cancel_key: None,
            ..Default::default()
        };
        let caps = resolve_provider_capabilities(provider_id, base_url, model);
        let (_url, body) = serialize_provider_chat_payload(&req);
        validate_provider_payload(&req, &caps, &body).unwrap_or_else(|e| {
            panic!("Provider {provider_id} failed payload validation: {e}");
        });

        if provider_id == "claude" {
            // Anthropic must merge the two tool results + trailing user message into one user turn
            let anth_msgs = body["messages"].as_array().unwrap();
            assert_eq!(anth_msgs.len(), 3);
            assert_eq!(anth_msgs[0]["role"], "user");
            assert_eq!(anth_msgs[1]["role"], "assistant");
            assert_eq!(anth_msgs[2]["role"], "user");
            assert_eq!(anth_msgs[2]["content"].as_array().unwrap().len(), 3);
        } else if provider_id == "groq" || provider_id == "gemini" {
            let oai_msgs = body["messages"].as_array().unwrap();
            assert_eq!(oai_msgs[3]["name"], "read_file");
            assert_eq!(oai_msgs[4]["name"], "find_symbol");
        }
        if provider_id == "vllm" || provider_id == "gemini" {
            assert_eq!(body["messages"][2]["content"], "");
        }
    }

    // Also verify Ollama native /api/chat when image + tool history coexist
    let mut ollama_vision_msgs = vec![AiChatMessage {
        role: "user".into(),
        content: "Check schematic".into(),
        images: Some(vec![AiChatImage {
            mime_type: "image/png".into(),
            data_uri: "data:image/png;base64,iVBORw0KGgo=".into(),
        }]),
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];
    ollama_vision_msgs.extend(base_messages.into_iter().skip(2).take(3));
    providers::sanitize_agent_transcript(&mut ollama_vision_msgs);
    let ollama_req = AiChatHttpRequest {
        provider_id: "ollama".into(),
        base_url: "http://127.0.0.1:11434/v1".into(),
        model: "qwen2.5-vl-32b".into(),
        api_key: None,
        messages: ollama_vision_msgs,
        temperature: Some(0.2),
        max_tokens: Some(2048),
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    };
    let ollama_caps =
        resolve_provider_capabilities("ollama", "http://127.0.0.1:11434/v1", "qwen2.5-vl-32b");
    let (ollama_url, ollama_body) = serialize_provider_chat_payload(&ollama_req);
    assert_eq!(ollama_url, "http://127.0.0.1:11434/api/chat");
    validate_provider_payload(&ollama_req, &ollama_caps, &ollama_body).unwrap();
    assert!(ollama_body["messages"][1]["tool_calls"][0]["function"]["arguments"].is_object());
    assert_eq!(ollama_body["messages"][2]["tool_name"], "read_file");
}

#[test]
fn validate_provider_payload_rejects_incompatible_and_malformed_requests() {
    // 1. Missing tool result name rejected for Groq Harmony
    let harmony_caps = resolve_provider_capabilities(
        "groq",
        "https://api.groq.com/openai/v1",
        "openai/gpt-oss-120b",
    );
    let dummy_req = AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "openai/gpt-oss-120b".into(),
        api_key: None,
        messages: vec![AiChatMessage {
            role: "user".into(),
            content: "hi".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        }],
        temperature: None,
        max_tokens: None,
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    };
    let bad_harmony_body = serde_json::json!({
        "model": "openai/gpt-oss-120b",
        "messages": [
            { "role": "user", "content": "hi" },
            { "role": "assistant", "content": null, "tool_calls": [{ "id": "c1", "type": "function", "function": { "name": "read_file", "arguments": "{}" } }] },
            { "role": "tool", "tool_call_id": "c1", "content": "ok" }
        ]
    });
    let err = validate_provider_payload(&dummy_req, &harmony_caps, &bad_harmony_body).unwrap_err();
    assert!(err.contains("requires 'name'"));

    // 2. Non-vision model rejects image payloads pre-send
    let vllm_caps = resolve_provider_capabilities(
        "vllm",
        "http://127.0.0.1:8000/v1",
        "Qwen/Qwen2.5-Coder-32B-Instruct",
    );
    let img_req = AiChatHttpRequest {
        provider_id: "vllm".into(),
        base_url: "http://127.0.0.1:8000/v1".into(),
        model: "Qwen/Qwen2.5-Coder-32B-Instruct".into(),
        api_key: None,
        messages: vec![AiChatMessage {
            role: "user".into(),
            content: "Check image".into(),
            images: Some(vec![AiChatImage {
                mime_type: "image/png".into(),
                data_uri: "data:image/png;base64,AAAA".into(),
            }]),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        }],
        temperature: None,
        max_tokens: None,
        enable_tools: None,
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    };
    let (_url, img_body) = serialize_provider_chat_payload(&img_req);
    let img_err = validate_provider_payload(&img_req, &vllm_caps, &img_body).unwrap_err();
    assert!(img_err.contains("does not support image inputs"));

    // 3. Consecutive Anthropic user messages rejected
    let anth_caps = resolve_provider_capabilities(
        "claude",
        "https://api.anthropic.com/v1",
        "claude-3-7-sonnet-latest",
    );
    let bad_anth_body = serde_json::json!({
        "model": "claude-3-7-sonnet-latest",
        "messages": [
            { "role": "user", "content": "one" },
            { "role": "user", "content": "two" }
        ]
    });
    let anth_err = validate_provider_payload(&dummy_req, &anth_caps, &bad_anth_body).unwrap_err();
    assert!(anth_err.contains("consecutive Anthropic 'user'"));
}

#[test]
fn adapt_tools_for_capabilities_caps_count_and_sanitizes_schemas() {
    let caps =
        resolve_provider_capabilities("ollama", "http://localhost:11434/v1", "qwen2.5-coder:32b");
    let raw_tools: Vec<serde_json::Value> = (0..20)
        .map(|i| {
            let name = if i == 19 {
                "read_file".to_string()
            } else {
                format!("custom_tool_{i}")
            };
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": name,
                    "description": "test",
                    "parameters": {
                        "$schema": "http://json-schema.org/draft-07/schema#",
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                            "arg": {
                                "anyOf": [{ "type": "string" }, { "type": "null" }],
                                "default": "x"
                            }
                        }
                    }
                }
            })
        })
        .collect();

    let adapted = adapt_tools_for_capabilities(raw_tools, &caps);
    assert_eq!(adapted.len(), 16);
    assert_eq!(adapted[0]["function"]["name"], "read_file");
    let params = &adapted[0]["function"]["parameters"];
    assert!(params.get("$schema").is_none());
    assert!(params.get("additionalProperties").is_none());
    assert!(params["properties"]["arg"].get("anyOf").is_none());
    assert_eq!(params["properties"]["arg"]["type"], "string");
}

#[test]
fn gemini_payload_validator_rejects_unsigned_assistant_tool_calls() {
    let req = AiChatHttpRequest {
        provider_id: "google".into(),
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        model: "gemini-3.8-flash".into(),
        api_key: None,
        messages: vec![],
        temperature: Some(0.2),
        max_tokens: Some(1024),
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    };
    let caps = adapter::resolve_provider_capabilities(&req.provider_id, &req.base_url, &req.model);
    let unsigned_payload = serde_json::json!({
        "model": "gemini-3.8-flash",
        "messages": [
            { "role": "user", "content": "Fix radio_manager.cpp" },
            {
                "role": "assistant",
                "content": null,
                "tool_calls": [{
                    "id": "call_unsigned",
                    "type": "function",
                    "function": { "name": "read_file", "arguments": "{\"path\":\"radio_manager.cpp\"}" }
                }]
            },
            {
                "role": "tool",
                "tool_call_id": "call_unsigned",
                "name": "read_file",
                "content": "{}"
            }
        ]
    });
    let err = adapter::validate_provider_payload(&req, &caps, &unsigned_payload)
        .expect_err("expected missing thought_signature rejection for Gemini");
    assert!(err.contains("thought_signature"));
}
