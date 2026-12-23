use super::super::*;
use super::{
    local_client, msg, read_http_json_body, tool_call_msg, tool_result_msg, write_http_response,
};

#[test]
fn detects_and_summarizes_groq_tool_use_failed_400() {
    let body = r#"{"error":{"message":"tool call validation failed: parameters for tool read_file did not match schema: errors: [missing properties: 'path']","type":"invalid_request_error","code":"tool_use_failed"}}"#;
    let (summary, code) = providers::extract_provider_error_summary(400, body);
    assert_eq!(code.as_deref(), Some("tool_use_failed"));
    assert!(summary.starts_with("HTTP 400: tool call validation failed"));
    assert!(providers::is_tool_use_validation_error(
        400,
        code.as_deref(),
        body
    ));
    assert!(!providers::is_tool_use_validation_error(
        401,
        code.as_deref(),
        body
    ));
}

#[test]
fn resolves_tool_name_from_tool_call_id_when_absent() {
    let messages = vec![
        msg("user", "Inspect main.ino"),
        tool_call_msg(vec![AiToolCall {
            id: "call_1".into(),
            name: "read_file".into(),
            arguments: serde_json::json!({ "path": "main.ino" }),
            extra_content: None,
        }]),
        tool_result_msg("call_1", r#"{"content":"void setup(){}"}"#, None),
    ];

    let (_, openai_body) = serialize_provider_chat_payload(&AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: "https://api.groq.com/openai/v1".into(),
        model: "openai/gpt-oss-120b".into(),
        messages,
        enable_tools: Some(true),
        ..Default::default()
    });

    assert_eq!(openai_body["messages"][2]["role"], "tool");
    assert_eq!(openai_body["messages"][2]["tool_call_id"], "call_1");
    assert_eq!(openai_body["messages"][2]["name"], "read_file");
}

#[test]
fn detects_harmony_protocol_errors_and_sanitizes_transcripts() {
    let harmony_body = r#"{"error":{"message":"HarmonyError: EncodingError: Message=render failed: Tools should have a name!","type":"invalid_request_error"}}"#;
    assert!(providers::is_harmony_protocol_error(400, harmony_body));
    assert!(!providers::is_harmony_protocol_error(401, harmony_body));
    assert!(!providers::is_harmony_protocol_error(
        400,
        r#"{"error":{"message":"Generic bad request"}}"#
    ));

    let mut messages = vec![
        tool_result_msg("orphan_0", "orphan leading tool", None),
        tool_call_msg(vec![
            AiToolCall {
                id: "call_dup".into(),
                name: "read_file".into(),
                arguments: serde_json::json!({ "path": "a.ino" }),
                extra_content: None,
            },
            AiToolCall {
                id: "".into(),
                name: "".into(),
                arguments: serde_json::json!({}),
                extra_content: None,
            },
        ]),
        tool_result_msg("call_dup", "ok a", None),
        tool_call_msg(vec![AiToolCall {
            id: "call_dup".into(),
            name: "compile_active_sketch".into(),
            arguments: serde_json::json!({}),
            extra_content: None,
        }]),
        tool_result_msg("call_dup", "compiled", Some("  ")),
        AiChatMessage {
            role: "assistant".into(),
            content: "Dangling text".into(),
            images: None,
            tool_calls: Some(vec![AiToolCall {
                id: "unmatched_call".into(),
                name: "find_files".into(),
                arguments: serde_json::json!({}),
                extra_content: None,
            }]),
            tool_call_id: None,
            tool_name: None,
        },
    ];

    let changed = providers::sanitize_agent_transcript(&mut messages);
    assert!(changed);
    assert_eq!(messages.len(), 5);
    assert_eq!(messages[0].role, "assistant");
    assert_eq!(messages[0].tool_calls.as_ref().unwrap().len(), 1);
    assert_eq!(messages[0].tool_calls.as_ref().unwrap()[0].id, "call_dup");
    assert_eq!(messages[1].role, "tool");
    assert_eq!(messages[1].tool_call_id.as_deref(), Some("call_dup"));
    assert_eq!(messages[1].tool_name.as_deref(), Some("read_file"));

    let second_id = messages[2].tool_calls.as_ref().unwrap()[0].id.clone();
    assert_ne!(second_id, "call_dup");
    assert_eq!(
        messages[3].tool_call_id.as_deref(),
        Some(second_id.as_str())
    );
    assert_eq!(
        messages[3].tool_name.as_deref(),
        Some("compile_active_sketch")
    );

    assert_eq!(messages[4].role, "assistant");
    assert_eq!(messages[4].content, "Dangling text");
    assert!(messages[4].tool_calls.is_none());
}

#[tokio::test]
async fn chat_completion_sends_tool_name_and_recovers_from_harmony_400() {
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen_bodies);

    let server = tokio::spawn(async move {
        for req_idx in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            if let Some(val) = read_http_json_body(&mut socket).await {
                seen_clone.lock().unwrap().push(val);
            }

            let (status, resp_body) = if req_idx == 0 {
                (
                    "400 Bad Request",
                    r#"{"error":{"message":"HarmonyError: EncodingError: Message=render failed: Tools should have a name!","type":"invalid_request_error"}}"#,
                )
            } else {
                (
                    "200 OK",
                    r#"{"choices":[{"message":{"content":"Fixed radio.begin","tool_calls":null}}]}"#,
                )
            };
            write_http_response(&mut socket, status, "application/json", resp_body).await;
        }
    });

    let req = AiChatHttpRequest {
        provider_id: "groq".into(),
        base_url: format!("http://{addr}/openai/v1"),
        model: "openai/gpt-oss-120b".into(),
        api_key: Some("test-key".into()),
        messages: vec![
            msg("user", "Fix RadioLib"),
            tool_call_msg(vec![AiToolCall {
                id: "call_1".into(),
                name: "read_file".into(),
                arguments: serde_json::json!({ "path": "main.ino" }),
                extra_content: None,
            }]),
            tool_result_msg("call_1", "int state = radio.begin();", None),
        ],
        temperature: Some(0.2),
        max_tokens: Some(512),
        enable_tools: Some(true),
        ..Default::default()
    };

    let client = local_client();
    let res = providers::chat_completion_with_client(req, None, &client)
        .await
        .expect("Harmony fallback should recover cleanly");
    assert_eq!(res.reply, "Fixed radio.begin");
    server.await.unwrap();

    let captured = seen_bodies.lock().unwrap();
    assert_eq!(captured.len(), 2);
    assert_eq!(captured[0]["messages"][2]["name"], "read_file");
    assert!(captured[1].get("tools").is_none());
}
