use super::super::*;

#[test]
fn gemini_thought_signature_round_trips_verbatim_and_strips_on_non_gemini() {
    let parsed_response = serde_json::json!({
        "choices": [{
            "message": {
                "content": null,
                "tool_calls": [{
                    "id": "call_gem_1",
                    "type": "function",
                    "extra_content": {
                        "google": {
                            "thought_signature": "opaque_sig_v1_abc123"
                        }
                    },
                    "function": {
                        "name": "read_file",
                        "arguments": r#"{"path":"radio_manager.cpp"}"#
                    }
                }]
            }
        }]
    });

    let (_reply, calls) = providers::parse_provider_chat_response(&parsed_response, false, false);
    let calls = calls.expect("expected parsed tool calls");
    assert_eq!(calls.len(), 1);
    assert_eq!(
        calls[0].extra_content.as_ref().unwrap()["google"]["thought_signature"],
        "opaque_sig_v1_abc123"
    );

    let messages = vec![
        AiChatMessage {
            role: "user".into(),
            content: "Fix SX1278".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "assistant".into(),
            content: String::new(),
            images: None,
            tool_calls: Some(calls),
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r#"{"content":"..."}"#.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("call_gem_1".into()),
            tool_name: Some("read_file".into()),
        },
    ];

    let gemini_req = AiChatHttpRequest {
        provider_id: "google".into(),
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        model: "gemini-3.8-flash".into(),
        api_key: None,
        messages: messages.clone(),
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
    let (_gem_url, gem_body) = serialize_provider_chat_payload(&gemini_req);
    assert_eq!(
        gem_body["messages"][1]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "opaque_sig_v1_abc123"
    );
    let gem_caps = adapter::resolve_provider_capabilities(
        &gemini_req.provider_id,
        &gemini_req.base_url,
        &gemini_req.model,
    );
    assert!(adapter::validate_provider_payload(&gemini_req, &gem_caps, &gem_body).is_ok());

    let groq_req = AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "openai/gpt-oss-120b".into(),
        api_key: None,
        messages,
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
    let (_groq_url, groq_body) = serialize_provider_chat_payload(&groq_req);
    assert!(groq_body["messages"][1]["tool_calls"][0]
        .get("extra_content")
        .is_none());
}

#[test]
fn anthropic_payload_attaches_ephemeral_cache_control_breakpoints() {
    let ephemeral = serde_json::json!({ "type": "ephemeral" });

    // Case 1: String last message -> converted to array block with cache_control
    let req_str = AiChatHttpRequest {
        provider_id: "anthropic".into(),
        base_url: "https://api.anthropic.com".into(),
        model: "claude-sonnet-4-20250514".into(),
        api_key: None,
        messages: vec![
            AiChatMessage {
                role: "system".into(),
                content: "You are an embedded C++ expert.".into(),
                images: None,
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "user".into(),
                content: "First question".into(),
                images: None,
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "assistant".into(),
                content: "First answer".into(),
                images: None,
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "user".into(),
                content: "Follow-up question".into(),
                images: None,
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            },
        ],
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
    let caps =
        resolve_provider_capabilities(&req_str.provider_id, &req_str.base_url, &req_str.model);
    let (_url, body) = serialize_provider_chat_payload(&req_str);
    validate_provider_payload(&req_str, &caps, &body).unwrap();

    assert_eq!(body["system"][0]["type"], "text");
    assert_eq!(body["system"][0]["text"], "You are an embedded C++ expert.");
    assert_eq!(body["system"][0]["cache_control"], ephemeral);

    #[cfg(feature = "proprietary")]
    {
        let tools = body["tools"].as_array().unwrap();
        assert!(!tools.is_empty());
        assert_eq!(tools.last().unwrap()["cache_control"], ephemeral);
        if tools.len() > 1 {
            assert!(tools[0].get("cache_control").is_none());
        }
    }

    let anth_msgs = body["messages"].as_array().unwrap();
    assert_eq!(anth_msgs.len(), 3);
    assert!(anth_msgs[0]["content"].is_string());
    let last_blocks = anth_msgs[2]["content"].as_array().unwrap();
    assert_eq!(last_blocks.len(), 1);
    assert_eq!(last_blocks[0]["type"], "text");
    assert_eq!(last_blocks[0]["text"], "Follow-up question");
    assert_eq!(last_blocks[0]["cache_control"], ephemeral);

    // Case 2: Array content last message (tool_result) -> attaches cache_control to last block
    let req_arr = AiChatHttpRequest {
        provider_id: "anthropic".into(),
        base_url: "https://api.anthropic.com".into(),
        model: "claude-sonnet-4-20250514".into(),
        api_key: None,
        messages: vec![
            AiChatMessage {
                role: "user".into(),
                content: "Check file".into(),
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
                    id: "tu_1".into(),
                    name: "read_file".into(),
                    arguments: serde_json::json!({ "path": "main.ino" }),
                    extra_content: None,
                }]),
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "tool".into(),
                content: "void setup() {}".into(),
                images: None,
                tool_calls: None,
                tool_call_id: Some("tu_1".into()),
                tool_name: Some("read_file".into()),
            },
        ],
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
    let (_u2, body2) = serialize_provider_chat_payload(&req_arr);
    validate_provider_payload(&req_arr, &caps, &body2).unwrap();
    let last_arr_blocks = body2["messages"][2]["content"].as_array().unwrap();
    assert_eq!(last_arr_blocks.last().unwrap()["cache_control"], ephemeral);
}

#[test]
fn openrouter_capabilities_and_payload_serialization_honor_routing_and_fallback_options() {
    use super::super::{AiProviderHeadersConfig, OpenRouterProviderPreferences};

    let caps = resolve_provider_capabilities(
        "openrouter",
        "https://openrouter.ai/api/v1",
        "anthropic/claude-sonnet-4",
    );
    assert_eq!(caps.protocol_family, ProtocolFamily::OpenAi);
    assert_eq!(caps.tool_dialect, ToolDialect::OpenAi);
    assert!(!caps.requires_tool_result_name);
    assert!(caps.supports_vision);
    assert_eq!(caps.context_window, 200_000);

    let (url, body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "openrouter".into(),
        base_url: "https://openrouter.ai/api/v1".into(),
        model: "anthropic/claude-sonnet-4".into(),
        messages: vec![AiChatMessage {
            role: "user".into(),
            content: "Fix sketch".into(),
            images: None,
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        }],
        fallback_models: Some(vec![
            "anthropic/claude-sonnet-4".into(),
            "deepseek/deepseek-chat-v3-0324".into(),
        ]),
        openrouter_provider: Some(OpenRouterProviderPreferences {
            sort: Some("price".into()),
            allow_fallbacks: Some(false),
            data_collection: Some("deny".into()),
            zdr: Some(true),
            order: Some(vec!["anthropic".into(), "google-vertex".into()]),
            ignore: Some(vec!["together".into()]),
        }),
        provider_headers: Some(AiProviderHeadersConfig {
            http_referer: Some("https://flashcodeide.com".into()),
            x_title: Some("FlashCode IDE".into()),
        }),
        ..Default::default()
    });

    assert_eq!(url, "https://openrouter.ai/api/v1/chat/completions");
    assert_eq!(body["model"], "anthropic/claude-sonnet-4");
    assert_eq!(
        body["models"],
        serde_json::json!([
            "anthropic/claude-sonnet-4",
            "deepseek/deepseek-chat-v3-0324"
        ])
    );
    assert_eq!(body["provider"]["sort"], "price");
    assert_eq!(body["provider"]["allow_fallbacks"], false);
    assert_eq!(body["provider"]["data_collection"], "deny");
    assert_eq!(body["provider"]["zdr"], true);
    assert_eq!(
        body["provider"]["order"],
        serde_json::json!(["anthropic", "google-vertex"])
    );
    assert_eq!(body["provider"]["ignore"], serde_json::json!(["together"]));
}

#[test]
fn thinking_off_avoids_unsupported_none_level_on_gemini3_openai_and_groq() {
    let base_msgs = vec![AiChatMessage {
        role: "user".into(),
        content: "hi".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    for (pid, url, model, expected_effort) in [
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-3.8-flash",
            "low",
        ),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-3-flash-preview",
            "minimal",
        ),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
            "none",
        ),
        ("openai", "https://api.openai.com/v1", "o3-mini", "low"),
        ("openai", "https://api.openai.com/v1", "gpt-5", "minimal"),
        ("openai", "https://api.openai.com/v1", "gpt-5.2", "none"),
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
            "low",
        ),
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "qwen/qwen3.8-27b",
            "none",
        ),
    ] {
        let (_u, body) = serialize_provider_chat_payload(&AiChatHttpRequest {
            provider_id: pid.into(),
            base_url: url.into(),
            model: model.into(),
            messages: base_msgs.clone(),
            thinking_mode: Some("off".into()),
            ..Default::default()
        });
        assert_eq!(
            body["reasoning_effort"], expected_effort,
            "unexpected reasoning_effort for {pid}/{model} with thinking_mode=off"
        );
        if pid == "groq" && model == "openai/gpt-oss-120b" {
            assert_eq!(body["include_reasoning"], false);
        }
    }

    // OpenRouter uses nested `reasoning: { enabled: false, exclude: true }` when off
    let (_u, or_off) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "openrouter".into(),
        base_url: "https://openrouter.ai/api/v1".into(),
        model: "anthropic/claude-sonnet-4".into(),
        messages: base_msgs.clone(),
        thinking_mode: Some("off".into()),
        ..Default::default()
    });
    assert!(or_off.get("reasoning_effort").is_none());
    assert_eq!(
        or_off["reasoning"],
        serde_json::json!({ "enabled": false, "exclude": true })
    );

    // NVIDIA NIM hybrid model uses chat_template_kwargs + reasoning_effort
    let (_u, nim_off) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "nvidia".into(),
        base_url: "https://integrate.api.nvidia.com/v1".into(),
        model: "qwen/qwen3.8-27b".into(),
        messages: base_msgs,
        thinking_mode: Some("off".into()),
        ..Default::default()
    });
    assert_eq!(
        nim_off["chat_template_kwargs"],
        serde_json::json!({ "enable_thinking": false })
    );
    assert_eq!(nim_off["reasoning_effort"], "none");
}
