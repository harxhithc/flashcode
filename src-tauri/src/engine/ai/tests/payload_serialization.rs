use super::super::*;

#[test]
fn serializes_multimodal_blocks_for_openai_anthropic_and_ollama() {
    let messages = vec![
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
            content: "Check schematic".into(),
            images: Some(vec![AiChatImage {
                mime_type: "image/png".into(),
                data_uri: "data:image/png;base64,iVBORw0KGgo=".into(),
            }]),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
    ];

    let (openai_url, openai_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "openai".into(),
        base_url: "https://api.openai.com/v1".into(),
        model: "gpt-4o".into(),
        api_key: None,
        messages: messages.clone(),
        temperature: None,
        max_tokens: None,
        enable_tools: None,
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    assert_eq!(openai_url, "https://api.openai.com/v1/chat/completions");
    assert_eq!(
        openai_body["messages"][1]["content"][1]["type"],
        "image_url"
    );

    let (anth_url, anth_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "anthropic".into(),
        base_url: "https://api.anthropic.com".into(),
        model: "claude-3-5-sonnet-latest".into(),
        api_key: None,
        messages: messages.clone(),
        temperature: None,
        max_tokens: None,
        enable_tools: None,
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    assert_eq!(anth_url, "https://api.anthropic.com/v1/messages");
    assert_eq!(anth_body["system"][0]["type"], "text");
    assert_eq!(anth_body["system"][0]["text"], "Embedded assistant");
    assert_eq!(
        anth_body["system"][0]["cache_control"],
        serde_json::json!({ "type": "ephemeral" })
    );
    assert_eq!(
        anth_body["messages"][0]["content"][1]["source"]["data"],
        "iVBORw0KGgo="
    );

    let (ollama_url, ollama_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "ollama".into(),
        base_url: "http://127.0.0.1:11434/v1".into(),
        model: "llava".into(),
        api_key: None,
        messages,
        temperature: None,
        max_tokens: None,
        enable_tools: None,
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    assert_eq!(ollama_url, "http://127.0.0.1:11434/api/chat");
    assert_eq!(ollama_body["messages"][1]["images"][0], "iVBORw0KGgo=");
}

#[test]
fn serializes_and_parses_tool_calls_for_openai_and_anthropic() {
    let messages = vec![
        AiChatMessage {
            role: "user".into(),
            content: "Fix the compile error".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "assistant".into(),
            content: String::new(),
            images: None,
            tool_calls: Some(vec![AiToolCall {
                id: "call_1".into(),
                name: "read_file".into(),
                arguments: serde_json::json!({ "path": "main.ino" }),
                extra_content: None,
            }]),
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r#"{"content":"void setup(){}"}"#.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("call_1".into()),
            tool_name: Some("read_file".into()),
        },
    ];

    let (_, openai_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "llama-3.3-70b-versatile".into(),
        api_key: None,
        messages: messages.clone(),
        temperature: None,
        max_tokens: None,
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    #[cfg(feature = "proprietary")]
    assert_eq!(openai_body["tools"].as_array().unwrap().len(), 19);
    #[cfg(feature = "proprietary")]
    assert_eq!(openai_body["tool_choice"], "auto");
    #[cfg(not(feature = "proprietary"))]
    assert!(openai_body.get("tools").is_none());
    assert_eq!(
        openai_body["messages"][1]["tool_calls"][0]["function"]["name"],
        "read_file"
    );
    assert_eq!(openai_body["messages"][2]["role"], "tool");
    assert_eq!(openai_body["messages"][2]["tool_call_id"], "call_1");
    assert_eq!(openai_body["messages"][2]["name"], "read_file");

    let (_, anth_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "anthropic".into(),
        base_url: "https://api.anthropic.com".into(),
        model: "claude-3-5-sonnet-latest".into(),
        api_key: None,
        messages,
        temperature: None,
        max_tokens: None,
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    #[cfg(feature = "proprietary")]
    assert_eq!(anth_body["tools"].as_array().unwrap().len(), 19);
    #[cfg(not(feature = "proprietary"))]
    assert!(anth_body.get("tools").is_none());
    assert_eq!(anth_body["messages"][1]["content"][0]["type"], "tool_use");
    assert_eq!(anth_body["messages"][2]["role"], "user");
    assert_eq!(
        anth_body["messages"][2]["content"][0]["type"],
        "tool_result"
    );

    let openai_resp = serde_json::json!({
        "choices": [{
            "message": {
                "content": null,
                "tool_calls": [{
                    "id": "call_abc",
                    "type": "function",
                    "function": {
                        "name": "compile_active_sketch",
                        "arguments": "{}"
                    }
                }]
            }
        }]
    });
    let (reply, calls) = parse_provider_chat_response(&openai_resp, false, false);
    assert_eq!(reply, "");
    assert_eq!(calls.unwrap()[0].name, "compile_active_sketch");

    let anth_resp = serde_json::json!({
        "content": [
            { "type": "text", "text": "Checking sketch..." },
            { "type": "tool_use", "id": "tu_1", "name": "read_serial_snapshot", "input": { "lines": 20 } }
        ]
    });
    let (a_reply, a_calls) = parse_provider_chat_response(&anth_resp, true, false);
    assert_eq!(a_reply, "Checking sketch...");
    let a_calls = a_calls.unwrap();
    assert_eq!(a_calls[0].name, "read_serial_snapshot");
    assert_eq!(a_calls[0].arguments["lines"], 20);
}

#[test]
fn reasoning_effort_only_emitted_for_supported_reasoning_models() {
    let base_msgs = vec![AiChatMessage {
        role: "user".into(),
        content: "Fix SX1278::begin".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    // Groq gpt-oss-120b, OpenAI o3-mini, and Gemini 3.8 Flash support reasoning_effort
    for (pid, url, model) in [
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
        ),
        ("openai", "https://api.openai.com/v1", "o3-mini"),
        (
            "google",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-3.8-flash",
        ),
    ] {
        let (_u, body) = serialize_provider_chat_payload(&AiChatHttpRequest {
            provider_id: pid.into(),
            base_url: url.into(),
            model: model.into(),
            api_key: None,
            messages: base_msgs.clone(),
            temperature: Some(0.2),
            max_tokens: Some(2048),
            enable_tools: Some(true),
            allowed_tools: None,
            reasoning_effort: Some("low".into()),
            thinking_mode: None,
            stream: Some(true),
            cancel_key: None,
            ..Default::default()
        });
        assert_eq!(
            body["reasoning_effort"], "low",
            "expected reasoning_effort for {model}"
        );
        assert_eq!(body["stream"], true, "expected stream=true for {model}");
    }

    // Non-reasoning models must NOT receive reasoning_effort
    for (pid, url, model) in [
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "llama-3.3-70b-versatile",
        ),
        ("openai", "https://api.openai.com/v1", "gpt-4o"),
        (
            "vllm",
            "http://127.0.0.1:8000/v1",
            "Qwen/Qwen2.5-Coder-32B-Instruct",
        ),
    ] {
        let (_u, body) = serialize_provider_chat_payload(&AiChatHttpRequest {
            provider_id: pid.into(),
            base_url: url.into(),
            model: model.into(),
            api_key: None,
            messages: base_msgs.clone(),
            temperature: Some(0.2),
            max_tokens: Some(2048),
            enable_tools: Some(true),
            allowed_tools: None,
            reasoning_effort: Some("low".into()),
            thinking_mode: None,
            stream: None,
            cancel_key: None,
            ..Default::default()
        });
        assert!(
            body.get("reasoning_effort").is_none(),
            "unexpected reasoning_effort on non-reasoning model {model}"
        );
    }
}

#[test]
fn o_series_reasoning_models_omit_temperature_and_use_max_completion_tokens() {
    let msgs = vec![AiChatMessage {
        role: "user".into(),
        content: "Optimize timer ISR".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    for model in ["o3-mini", "o1", "o1-mini", "o4-mini"] {
        assert!(adapter::is_openai_reasoning_model(
            "openai",
            "https://api.openai.com/v1",
            model
        ));
        let req = AiChatHttpRequest {
            provider_id: "openai".into(),
            base_url: "https://api.openai.com/v1".into(),
            model: model.into(),
            api_key: None,
            messages: msgs.clone(),
            temperature: Some(0.5),
            max_tokens: Some(2048),
            enable_tools: Some(true),
            allowed_tools: None,
            reasoning_effort: Some("high".into()),
            thinking_mode: None,
            stream: None,
            cancel_key: None,
            ..Default::default()
        };
        let caps = resolve_provider_capabilities(&req.provider_id, &req.base_url, &req.model);
        let (_url, body) = serialize_provider_chat_payload(&req);
        assert!(
            body.get("temperature").is_none(),
            "temperature must be omitted for {model}"
        );
        assert!(
            body.get("max_tokens").is_none(),
            "max_tokens must be omitted for {model}"
        );
        assert_eq!(body["max_completion_tokens"], 2048);
        assert_eq!(body["reasoning_effort"], "high");
        validate_provider_payload(&req, &caps, &body)
            .unwrap_or_else(|e| panic!("validation failed for {model}: {e}"));
    }

    assert!(!adapter::is_openai_reasoning_model(
        "groq",
        "https://api.groq.com/openai/v1",
        "o3-mini"
    ));
    assert!(!adapter::is_openai_reasoning_model(
        "vllm",
        "http://127.0.0.1:8000/v1",
        "o3-mini"
    ));

    for (pid, url, model) in [
        ("openai", "https://api.openai.com/v1", "gpt-4o"),
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
        ),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
        ),
    ] {
        let (_url, body) = serialize_provider_chat_payload(&AiChatHttpRequest {
            provider_id: pid.into(),
            base_url: url.into(),
            model: model.into(),
            api_key: None,
            messages: msgs.clone(),
            temperature: Some(0.4),
            max_tokens: Some(1024),
            enable_tools: None,
            allowed_tools: None,
            reasoning_effort: None,
            thinking_mode: None,
            stream: None,
            cancel_key: None,
            ..Default::default()
        });
        assert!(
            body.get("temperature").is_some(),
            "temperature must remain for {model}"
        );
        assert_eq!(body["max_tokens"], 1024);
        assert!(
            body.get("max_completion_tokens").is_none(),
            "max_completion_tokens must not be emitted for {model}"
        );
    }
}
