// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use flashcode_lib::engine::ai::{
    providers, resolve_provider_capabilities, serialize_provider_chat_payload,
    validate_provider_payload, AiChatMessage, AiToolCall,
};

#[test]
fn phase4_compaction_eviction_and_cache_restoration_wire_integration() {
    let mut transcript = vec![
        AiChatMessage {
            role: "user".into(),
            content: "Fix RadioLib units in radio_manager.cpp".into(),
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
                id: "c1_evicted".into(),
                name: "read_file".into(),
                arguments: serde_json::json!({ "path": "radio_manager.h" }),
                extra_content: None,
            }]),
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r#"{"compacted":true,"tool":"read_file","target":"radio_manager.h"}"#.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("c1_evicted".into()),
            tool_name: Some("read_file".into()),
        },
        AiChatMessage {
            role: "assistant".into(),
            content: String::new(),
            images: None,
            tool_calls: Some(vec![AiToolCall {
                id: "c2_restored".into(),
                name: "read_file".into(),
                arguments: serde_json::json!({ "path": "radio_manager.h" }),
                extra_content: Some(serde_json::json!({
                    "google": { "thought_signature": "sig_cache_restore" }
                })),
            }]),
            tool_call_id: None,
            tool_name: None,
        },
        AiChatMessage {
            role: "tool".into(),
            content: r##"{"ok":true,"summary":"Read radio_manager.h","data":{"content":"#include <RadioLib.h>"}}"##.into(),
            images: None,
            tool_calls: None,
            tool_call_id: Some("c2_restored".into()),
            tool_name: Some("read_file".into()),
        },
    ];

    providers::sanitize_agent_transcript(&mut transcript);

    for (pid, url, model) in [
        (
            "groq",
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
        ),
        (
            "google",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-3.8-flash",
        ),
    ] {
        let req =
            crate::capabilities::make_chat_req(pid, url.into(), model, "", transcript.clone());
        let caps = resolve_provider_capabilities(pid, url, model);
        let (_u, body) = serialize_provider_chat_payload(&req);
        validate_provider_payload(&req, &caps, &body).expect("valid compacted/restored payload");
        assert_eq!(body["messages"][2]["name"], "read_file");
        assert_eq!(body["messages"][4]["name"], "read_file");
    }
}
