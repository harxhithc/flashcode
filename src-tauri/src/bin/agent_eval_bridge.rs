// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use flashcode_lib::engine::ai::{
    parse_provider_chat_response, resolve_provider_capabilities, serialize_provider_chat_payload,
    validate_provider_payload, AiChatHttpRequest, AiToolCall, ProviderCapabilities,
};
use serde::{Deserialize, Serialize};
use std::io::{self, Read};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PayloadCheckInput {
    context: String,
    request: AiChatHttpRequest,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PayloadCheckOutput {
    context: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    url: String,
    body: serde_json::Value,
    capabilities: ProviderCapabilities,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResponseParseCheckInput {
    context: String,
    is_anthropic: bool,
    is_ollama: bool,
    raw_response: serde_json::Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResponseParseCheckOutput {
    context: String,
    reply: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_calls: Option<Vec<AiToolCall>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CapabilityCheckInput {
    provider_id: String,
    model: String,
    #[serde(default)]
    base_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CapabilityCheckOutput {
    provider_id: String,
    model: String,
    base_url: String,
    capabilities: ProviderCapabilities,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeRequest {
    #[serde(default)]
    payload_checks: Vec<PayloadCheckInput>,
    #[serde(default)]
    response_parse_checks: Vec<ResponseParseCheckInput>,
    #[serde(default)]
    capability_checks: Vec<CapabilityCheckInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeResponse {
    payload_results: Vec<PayloadCheckOutput>,
    response_parse_results: Vec<ResponseParseCheckOutput>,
    capability_results: Vec<CapabilityCheckOutput>,
}

fn default_capability_matrix_inputs() -> Vec<CapabilityCheckInput> {
    vec![
        CapabilityCheckInput {
            provider_id: "groq".into(),
            model: "qwen/qwen3.8-27b".into(),
            base_url: "https://api.groq.com/openai/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "groq".into(),
            model: "openai/gpt-oss-120b".into(),
            base_url: "https://api.groq.com/openai/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "groq".into(),
            model: "openai/gpt-oss-20b".into(),
            base_url: "https://api.groq.com/openai/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "groq".into(),
            model: "llama-3.3-70b-versatile".into(),
            base_url: "https://api.groq.com/openai/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "groq".into(),
            model: "llama-3.1-8b-instant".into(),
            base_url: "https://api.groq.com/openai/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "gemini".into(),
            model: "gemini-3.8-flash".into(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        },
        CapabilityCheckInput {
            provider_id: "gemini".into(),
            model: "gemini-2.5-flash".into(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        },
        CapabilityCheckInput {
            provider_id: "google".into(),
            model: "gemini-3.8-flash".into(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
        },
        CapabilityCheckInput {
            provider_id: "openai".into(),
            model: "o3-mini".into(),
            base_url: "https://api.openai.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openai".into(),
            model: "gpt-4o".into(),
            base_url: "https://api.openai.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openai".into(),
            model: "gpt-4.1".into(),
            base_url: "https://api.openai.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "claude".into(),
            model: "claude-3-7-sonnet-latest".into(),
            base_url: "https://api.anthropic.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "anthropic".into(),
            model: "claude-3-5-haiku-latest".into(),
            base_url: "https://api.anthropic.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "nvidia".into(),
            model: "mistralai/codestral-22b-instruct-v0.1".into(),
            base_url: "https://integrate.api.nvidia.com/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openrouter".into(),
            model: "anthropic/claude-sonnet-4".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openrouter".into(),
            model: "google/gemini-2.5-flash".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openrouter".into(),
            model: "deepseek/deepseek-chat-v3-0324".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "openrouter".into(),
            model: "openai/o3-mini".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "ollama".into(),
            model: "qwen2.5-coder:7b".into(),
            base_url: "http://localhost:11434/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "ollama".into(),
            model: "qwen2.5-coder:32b".into(),
            base_url: "http://localhost:11434/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "vllm".into(),
            model: "Qwen/Qwen2.5-Coder-32B-Instruct".into(),
            base_url: "http://127.0.0.1:8000/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "vllm".into(),
            model: "Qwen/Qwen2.5-Coder-7B-Instruct".into(),
            base_url: "http://127.0.0.1:8000/v1".into(),
        },
        CapabilityCheckInput {
            provider_id: "lmstudio".into(),
            model: "qwen3.5-4b".into(),
            base_url: "http://localhost:1234/v1".into(),
        },
    ]
}

fn eval_capabilities(items: Vec<CapabilityCheckInput>) -> Vec<CapabilityCheckOutput> {
    items
        .into_iter()
        .map(|item| {
            let capabilities =
                resolve_provider_capabilities(&item.provider_id, &item.base_url, &item.model);
            CapabilityCheckOutput {
                provider_id: item.provider_id,
                model: item.model,
                base_url: item.base_url,
                capabilities,
            }
        })
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--capability-matrix") {
        let out = eval_capabilities(default_capability_matrix_inputs());
        let json = serde_json::to_string_pretty(&out).expect("serialize capability matrix");
        if let Some(path) = args.get(2) {
            std::fs::write(path, format!("{json}\n")).expect("write capability matrix");
        } else {
            println!("{json}");
        }
        return;
    }

    let mut raw_input = String::new();
    io::stdin()
        .read_to_string(&mut raw_input)
        .expect("read bridge stdin");
    let req: BridgeRequest = serde_json::from_str(&raw_input).expect("parse bridge request JSON");

    let payload_results = req
        .payload_checks
        .into_iter()
        .map(|item| {
            let capabilities = resolve_provider_capabilities(
                &item.request.provider_id,
                &item.request.base_url,
                &item.request.model,
            );
            let (url, body) = serialize_provider_chat_payload(&item.request);
            match validate_provider_payload(&item.request, &capabilities, &body) {
                Ok(()) => PayloadCheckOutput {
                    context: item.context,
                    ok: true,
                    error: None,
                    url,
                    body,
                    capabilities,
                },
                Err(err) => PayloadCheckOutput {
                    context: item.context,
                    ok: false,
                    error: Some(err),
                    url,
                    body,
                    capabilities,
                },
            }
        })
        .collect();

    let response_parse_results = req
        .response_parse_checks
        .into_iter()
        .map(|item| {
            let (reply, tool_calls) =
                parse_provider_chat_response(&item.raw_response, item.is_anthropic, item.is_ollama);
            ResponseParseCheckOutput {
                context: item.context,
                reply,
                tool_calls,
            }
        })
        .collect();

    let capability_results = eval_capabilities(req.capability_checks);

    let resp = BridgeResponse {
        payload_results,
        response_parse_results,
        capability_results,
    };
    println!(
        "{}",
        serde_json::to_string(&resp).expect("serialize bridge response")
    );
}
