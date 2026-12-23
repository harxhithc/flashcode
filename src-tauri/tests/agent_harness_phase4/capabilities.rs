// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use flashcode_lib::engine::ai::{providers, AiChatHttpRequest, AiChatMessage, AiToolCall};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub(crate) fn make_chat_req(
    provider_id: &str,
    base_url: String,
    model: &str,
    api_key: &str,
    messages: Vec<AiChatMessage>,
) -> AiChatHttpRequest {
    AiChatHttpRequest {
        provider_id: provider_id.into(),
        base_url,
        model: model.into(),
        api_key: if api_key.is_empty() {
            None
        } else {
            Some(api_key.into())
        },
        messages,
        temperature: Some(0.2),
        max_tokens: Some(2048),
        enable_tools: Some(true),
        allowed_tools: None,
        reasoning_effort: Some("low".into()),
        thinking_mode: None,
        stream: Some(false),
        cancel_key: None,
        ..Default::default()
    }
}

fn push_tool_roundtrip(messages: &mut Vec<AiChatMessage>, tool_calls: &[AiToolCall], name: &str) {
    messages.push(AiChatMessage {
        role: "assistant".into(),
        content: String::new(),
        images: None,
        tool_calls: Some(tool_calls.to_vec()),
        tool_call_id: None,
        tool_name: None,
    });
    messages.push(AiChatMessage {
        role: "tool".into(),
        content: r#"{"ok":true}"#.into(),
        images: None,
        tool_calls: None,
        tool_call_id: Some(tool_calls[0].id.clone()),
        tool_name: Some(name.into()),
    });
}

async fn read_http_json_body(socket: &mut tokio::net::TcpStream) -> serde_json::Value {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut expected_len = None;
    let mut header_end = None;
    loop {
        let n = socket.read(&mut chunk).await.unwrap();
        if n == 0 {
            panic!("unexpected EOF while reading HTTP request body");
        }
        buf.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let headers = String::from_utf8_lossy(&buf[..pos]);
                for line in headers.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            expected_len = v.trim().parse::<usize>().ok();
                        }
                    }
                }
            }
        }
        if let (Some(hend), Some(clen)) = (header_end, expected_len) {
            if buf.len() >= hend + clen {
                return serde_json::from_slice(&buf[hend..hend + clen]).unwrap();
            }
        }
    }
}

#[tokio::test]
async fn phase4_gemini_thought_signature_and_groq_gemini_bidirectional_switch_http() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = Arc::clone(&captured_bodies);

    let server = tokio::spawn(async move {
        for turn in 0..4 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let val = read_http_json_body(&mut socket).await;
            captured_clone.lock().unwrap().push(val);

            let resp_body = match turn {
                0 => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "groq_turn1",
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
                                "id": "gem_turn2",
                                "type": "function",
                                "extra_content": { "google": { "thought_signature": "opaque_sig_turn2" } },
                                "function": { "name": "library_api", "arguments": "{\"library\":\"RadioLib\"}" }
                            }]
                        }
                    }]
                }),
                2 => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "groq_turn3",
                                "type": "function",
                                "function": { "name": "apply_patch", "arguments": "{\"path\":\"radio_manager.cpp\",\"summary\":\"Fix\"}" }
                            }]
                        }
                    }]
                }),
                _ => serde_json::json!({
                    "choices": [{
                        "message": {
                            "content": "Completed across Groq and Gemini.",
                            "tool_calls": null
                        }
                    }]
                }),
            }
            .to_string();

            let http = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                resp_body.len(),
                resp_body
            );
            socket.write_all(http.as_bytes()).await.unwrap();
        }
    });

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let groq_url = format!("http://{addr}/openai/v1");
    let gem_url = format!("http://{addr}/v1beta/openai");
    let mut messages = vec![AiChatMessage {
        role: "user".into(),
        content: "Fix RadioLib".into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }];

    // Turn 0: Groq
    let res0 = providers::chat_completion_with_client(
        make_chat_req(
            "groq",
            groq_url.clone(),
            "openai/gpt-oss-120b",
            "gsk_test",
            messages.clone(),
        ),
        None,
        &client,
    )
    .await
    .unwrap();
    push_tool_roundtrip(&mut messages, &res0.tool_calls.unwrap(), "read_file");

    // Turn 1: Switch Groq -> Gemini
    let res1 = providers::chat_completion_with_client(
        make_chat_req(
            "google",
            gem_url.clone(),
            "gemini-3.8-flash",
            "AIzaTest",
            messages.clone(),
        ),
        None,
        &client,
    )
    .await
    .unwrap();
    let tc1 = res1.tool_calls.unwrap();
    assert_eq!(
        tc1[0].extra_content.as_ref().unwrap()["google"]["thought_signature"],
        "opaque_sig_turn2"
    );
    push_tool_roundtrip(&mut messages, &tc1, "library_api");

    // Turn 2: Switch Gemini -> Groq (must strip extra_content)
    let res2 = providers::chat_completion_with_client(
        make_chat_req(
            "groq",
            groq_url,
            "openai/gpt-oss-120b",
            "gsk_test",
            messages.clone(),
        ),
        None,
        &client,
    )
    .await
    .unwrap();
    push_tool_roundtrip(&mut messages, &res2.tool_calls.unwrap(), "apply_patch");

    // Turn 3: Switch Groq -> Gemini (preserves opaque_sig_turn2 & injects skip validator on Groq calls)
    let res3 = providers::chat_completion_with_client(
        make_chat_req("google", gem_url, "gemini-3.8-flash", "AIzaTest", messages),
        None,
        &client,
    )
    .await
    .unwrap();
    assert_eq!(res3.reply, "Completed across Groq and Gemini.");
    server.await.unwrap();

    let sent = captured_bodies.lock().unwrap();
    assert_eq!(sent.len(), 4);
    assert_eq!(
        sent[1]["messages"][1]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "skip_thought_signature_validator"
    );
    assert!(sent[2]["messages"][3]["tool_calls"][0]
        .get("extra_content")
        .is_none());
    assert_eq!(sent[2]["messages"][4]["name"], "library_api");
    assert_eq!(
        sent[3]["messages"][1]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "skip_thought_signature_validator"
    );
    assert_eq!(
        sent[3]["messages"][3]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "opaque_sig_turn2"
    );
    assert_eq!(
        sent[3]["messages"][5]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "skip_thought_signature_validator"
    );
}
