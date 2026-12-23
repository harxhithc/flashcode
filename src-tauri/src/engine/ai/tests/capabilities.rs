use super::super::*;

#[cfg(feature = "proprietary")]
#[test]
fn serialize_provider_chat_payload_filters_tools_by_allowed_tools_subset() {
    let subset = vec![
        "read_file".to_string(),
        "find_symbol".to_string(),
        "apply_patch".to_string(),
        "compile_active_sketch".to_string(),
        "get_compile_diagnostics".to_string(),
    ];
    let messages = vec![AiChatMessage {
        role: "user".into(),
        content: "Fix SX1278::begin".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    let (_, openai_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "llama-3.1-8b-instant".into(),
        api_key: None,
        messages: messages.clone(),
        temperature: None,
        max_tokens: None,
        enable_tools: Some(true),
        allowed_tools: Some(subset.clone()),
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    let openai_tools = openai_body["tools"].as_array().unwrap();
    assert_eq!(openai_tools.len(), 5);
    assert!(openai_tools
        .iter()
        .all(|t| subset.contains(&t["function"]["name"].as_str().unwrap().to_string())));

    let (_, anth_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "anthropic".into(),
        base_url: "https://api.anthropic.com".into(),
        model: "claude-3-5-haiku-latest".into(),
        api_key: None,
        messages,
        temperature: None,
        max_tokens: None,
        enable_tools: Some(true),
        allowed_tools: Some(subset.clone()),
        reasoning_effort: None,
        thinking_mode: None,
        stream: None,
        cancel_key: None,
        ..Default::default()
    });
    let anth_tools = anth_body["tools"].as_array().unwrap();
    assert_eq!(anth_tools.len(), 5);
}

#[test]
fn capability_registry_covers_all_six_provider_families() {
    let openai = resolve_provider_capabilities("openai", "https://api.openai.com/v1", "gpt-4o");
    assert_eq!(openai.protocol_family, ProtocolFamily::OpenAi);
    assert_eq!(openai.tool_dialect, ToolDialect::OpenAi);
    assert!(!openai.requires_tool_result_name);
    assert_eq!(openai.max_tools, 128);
    assert_eq!(openai.schema_complexity, SchemaComplexity::Full);
    assert_eq!(openai.rate_limit_class, RateLimitClass::Standard);
    assert!(openai.supports_vision);

    let anthropic = resolve_provider_capabilities(
        "claude",
        "https://api.anthropic.com/v1",
        "claude-3-7-sonnet-latest",
    );
    assert_eq!(anthropic.protocol_family, ProtocolFamily::Anthropic);
    assert_eq!(anthropic.tool_dialect, ToolDialect::Anthropic);
    assert!(!anthropic.requires_tool_result_name);
    assert_eq!(anthropic.max_tools, 64);
    assert_eq!(anthropic.context_window, 200_000);

    let gemini = resolve_provider_capabilities(
        "gemini",
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "gemini-2.5-flash",
    );
    assert_eq!(gemini.protocol_family, ProtocolFamily::OpenAi);
    assert_eq!(gemini.tool_dialect, ToolDialect::GeminiOpenAi);
    assert!(gemini.requires_tool_result_name);
    assert_eq!(gemini.schema_complexity, SchemaComplexity::Standard);
    assert_eq!(gemini.rate_limit_class, RateLimitClass::FreeStandard);

    let harmony = resolve_provider_capabilities(
        "groq",
        "https://api.groq.com/openai/v1",
        "openai/gpt-oss-120b",
    );
    assert_eq!(harmony.protocol_family, ProtocolFamily::OpenAi);
    assert_eq!(harmony.tool_dialect, ToolDialect::GroqHarmony);
    assert!(harmony.requires_tool_result_name);
    assert_eq!(harmony.max_tools, 32);
    assert_eq!(harmony.rate_limit_class, RateLimitClass::FreeFast);

    let ollama_small =
        resolve_provider_capabilities("ollama", "http://localhost:11434/v1", "qwen2.5-coder:7b");
    assert_eq!(ollama_small.protocol_family, ProtocolFamily::Ollama);
    assert_eq!(ollama_small.tool_dialect, ToolDialect::None);
    assert!(!ollama_small.supports_native_tools);
    assert_eq!(ollama_small.max_tools, 0);

    let ollama_large =
        resolve_provider_capabilities("ollama", "http://localhost:11434/v1", "qwen2.5-coder:32b");
    assert_eq!(ollama_large.protocol_family, ProtocolFamily::Ollama);
    assert_eq!(ollama_large.tool_dialect, ToolDialect::Ollama);
    assert!(ollama_large.supports_native_tools);
    assert_eq!(ollama_large.max_tools, 16);
    assert_eq!(ollama_large.schema_complexity, SchemaComplexity::Simple);

    let vllm = resolve_provider_capabilities(
        "vllm",
        "http://127.0.0.1:8000/v1",
        "Qwen/Qwen2.5-Coder-32B-Instruct",
    );
    assert_eq!(vllm.protocol_family, ProtocolFamily::OpenAi);
    assert_eq!(vllm.tool_dialect, ToolDialect::Vllm);
    assert!(!vllm.requires_tool_result_name);
    assert_eq!(vllm.max_tools, 24);
    assert_eq!(vllm.schema_complexity, SchemaComplexity::Standard);
}

#[test]
fn simple_schema_complexity_compacts_verbose_tool_descriptions() {
    let caps = resolve_provider_capabilities("lmstudio", "http://localhost:1234/v1", "qwen3.5-4b");
    assert!(caps.small_model_mode);
    assert_eq!(
        caps.schema_complexity,
        super::super::adapter::SchemaComplexity::Simple
    );

    let tools = vec![serde_json::json!({
        "type": "function",
        "function": {
            "name": "apply_patch",
            "description": "Apply targeted search/replace blocks, unified diff hunks, or full edits. Never guess paths and always check compiler diagnostics after staging.",
            "parameters": {
                "$schema": "http://json-schema.org/draft-07/schema#",
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative path to the file inside the active sketch directory or header folder."
                    }
                },
                "required": ["path"]
            }
        }
    })];

    let adapted = adapt_tools_for_capabilities(tools, &caps);
    let fn_desc = adapted[0]["function"]["description"].as_str().unwrap();
    let prop_desc = adapted[0]["function"]["parameters"]["properties"]["path"]["description"]
        .as_str()
        .unwrap();
    assert!(
        fn_desc.chars().count() <= 90,
        "expected compact tool desc, got: {fn_desc}"
    );
    assert!(
        prop_desc.chars().count() <= 56,
        "expected compact prop desc, got: {prop_desc}"
    );
    assert_eq!(
        adapted[0]["function"]["parameters"]["required"],
        serde_json::json!(["path"])
    );
}

#[test]
fn hybrid_thinking_capabilities_vision_patterns_and_payload_serialization() {
    assert!(is_hybrid_thinking_model("qwen3.5-4b"));
    assert!(is_hybrid_thinking_model("Qwen/Qwen3-32B"));
    assert!(is_hybrid_thinking_model("deepseek-r1:7b"));
    assert!(is_hybrid_thinking_model("o3-mini"));
    assert!(is_hybrid_thinking_model("gemini-2.5-flash"));
    assert!(!is_hybrid_thinking_model("Qwen/Qwen2.5-Coder-32B-Instruct"));
    assert!(!is_hybrid_thinking_model("gpt-4o"));

    let qwen_caps =
        resolve_provider_capabilities("lmstudio", "http://localhost:1234/v1", "qwen3.5-4b");
    assert!(qwen_caps.supports_vision);
    assert!(qwen_caps.supports_thinking_toggle);
    assert_eq!(
        qwen_caps.thinking_control_dialect,
        ThinkingControlDialect::ChatTemplateEnableThinking
    );
    assert!(!qwen_caps.supports_reasoning_effort);

    let vl_caps = resolve_provider_capabilities("vllm", "http://127.0.0.1:8000/v1", "qwen3-vl-8b");
    assert!(vl_caps.supports_vision);
    let vl35_caps =
        resolve_provider_capabilities("vllm", "http://127.0.0.1:8000/v1", "qwen3.5-vl-4b");
    assert!(vl35_caps.supports_vision);

    let msg = vec![AiChatMessage {
        role: "user".into(),
        content: "hi".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    // 1. LM Studio qwen3.5-4b with thinking_mode = "off"
    let (_, off_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "lmstudio".into(),
        base_url: "http://localhost:1234/v1".into(),
        model: "qwen3.5-4b".into(),
        messages: msg.clone(),
        thinking_mode: Some("off".into()),
        stream: Some(true),
        ..Default::default()
    });
    assert_eq!(off_body["reasoning_effort"], "none");
    assert_eq!(
        off_body["chat_template_kwargs"],
        serde_json::json!({ "enable_thinking": false })
    );
    assert_eq!(
        off_body["stream_options"],
        serde_json::json!({ "include_usage": true })
    );

    // 2. LM Studio local-model with thinking_mode = "off"
    let (_, local_off) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "lmstudio".into(),
        base_url: "http://localhost:1234/v1".into(),
        model: "local-model".into(),
        messages: msg.clone(),
        thinking_mode: Some("off".into()),
        ..Default::default()
    });
    assert_eq!(local_off["reasoning_effort"], "none");
    assert_eq!(
        local_off["chat_template_kwargs"],
        serde_json::json!({ "enable_thinking": false })
    );

    // 3. LM Studio qwen3.5-4b with thinking_mode = "medium"
    let (_, med_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "lmstudio".into(),
        base_url: "http://localhost:1234/v1".into(),
        model: "qwen3.5-4b".into(),
        messages: msg.clone(),
        thinking_mode: Some("medium".into()),
        ..Default::default()
    });
    assert_eq!(med_body["reasoning_effort"], "medium");
    assert_eq!(
        med_body["chat_template_kwargs"],
        serde_json::json!({ "enable_thinking": true })
    );

    // 4. Ollama /v1/chat/completions (uses `reasoning_effort`) and native /api/chat (uses `think`)
    let (_, ollama_v1) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "ollama".into(),
        base_url: "http://127.0.0.1:11434/v1".into(),
        model: "qwen3:8b".into(),
        messages: msg.clone(),
        thinking_mode: Some("off".into()),
        stream: Some(true),
        ..Default::default()
    });
    assert_eq!(ollama_v1["reasoning_effort"], "none");
    assert!(ollama_v1.get("think").is_none());
    assert_eq!(
        ollama_v1["stream_options"],
        serde_json::json!({ "include_usage": true })
    );

    let (ollama_native_url, ollama_native) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "ollama".into(),
        base_url: "http://127.0.0.1:11434/v1".into(),
        model: "qwen3.5-4b".into(),
        messages: vec![AiChatMessage {
            role: "user".into(),
            content: "inspect".into(),
            images: Some(vec![AiChatImage {
                mime_type: "image/png".into(),
                data_uri: "data:image/png;base64,AAAA".into(),
            }]),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        }],
        thinking_mode: Some("off".into()),
        stream: Some(true),
        ..Default::default()
    });
    assert_eq!(ollama_native_url, "http://127.0.0.1:11434/api/chat");
    assert_eq!(ollama_native["think"], false);
    assert!(ollama_native.get("stream_options").is_none());
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatrixEntry {
    provider_id: String,
    model: String,
    base_url: String,
    capabilities: crate::engine::ai::adapter::ProviderCapabilities,
}

/// `evals/rust-capability-matrix.json` is the cross-language capability contract.
/// The Rust resolver and the TypeScript resolver must both agree with it.
#[test]
fn capability_matrix_entries_match_rust_resolution() {
    let raw = include_str!("../../../../../evals/rust-capability-matrix.json");
    let entries: Vec<MatrixEntry> =
        serde_json::from_str(raw).expect("capability matrix must be valid JSON");
    assert!(!entries.is_empty(), "capability matrix must not be empty");

    for (i, entry) in entries.iter().enumerate() {
        let resolved =
            resolve_provider_capabilities(&entry.provider_id, &entry.base_url, &entry.model);
        let expected = serde_json::to_value(&entry.capabilities).expect("matrix serializes");
        let actual = serde_json::to_value(&resolved).expect("resolved caps serialize");
        let expected_obj = expected
            .as_object()
            .expect("matrix capabilities must be a JSON object");
        for (field, expected_val) in expected_obj {
            let actual_val = actual.get(field);
            assert_eq!(
                actual_val,
                Some(expected_val),
                "matrix[{i}] {}/{} {field}: rust={actual_val:?} json={expected_val}",
                entry.provider_id,
                entry.model
            );
        }
    }
}
