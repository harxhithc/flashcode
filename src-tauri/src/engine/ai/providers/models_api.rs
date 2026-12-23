use std::collections::HashSet;
use std::time::Duration;

use crate::engine::http::{load_policy_async, shared_http_client, shared_local_http_client};
use crate::engine::policy::validate_ai_endpoint_against_policy;

use super::endpoints::{build_models_url, is_lmstudio_provider, is_local_ai_provider};
use super::local_models::{invalidate_local_model_cache, parse_lmstudio_loaded_model};
use super::request::{apply_provider_auth_and_headers, resolve_key_for_provider};
use crate::engine::ai::{
    AiListModelsRequest, AiListModelsResponse, AiListedModelInfo, AiTestConnectionRequest,
    AiTestConnectionResponse,
};

async fn fetch_models_endpoint(
    provider_id: &str,
    base_url: &str,
    explicit_key: Option<String>,
    provider_headers: Option<&crate::engine::ai::AiProviderHeadersConfig>,
    fail_prefix: &str,
) -> Result<(reqwest::Response, u64), (u64, String)> {
    let models_url = build_models_url(base_url);
    let policy = load_policy_async().await;
    validate_ai_endpoint_against_policy(&models_url, &policy).map_err(|err| (0, err))?;

    let start = std::time::Instant::now();
    let api_key = resolve_key_for_provider(provider_id, explicit_key).await;
    let client = if is_local_ai_provider(provider_id, base_url) {
        shared_local_http_client()
    } else {
        shared_http_client()
    };
    let builder = apply_provider_auth_and_headers(
        client
            .get(&models_url)
            .timeout(Duration::from_secs(15))
            .header("Content-Type", "application/json"),
        provider_id,
        base_url,
        api_key.as_deref(),
        provider_headers,
    );

    match builder.send().await {
        Ok(resp) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            if resp.status().is_success() {
                Ok((resp, latency_ms))
            } else {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                let preview: String = text.chars().take(150).collect();
                Err((latency_ms, format!("HTTP {}: {}", status, preview)))
            }
        }
        Err(e) => Err((
            start.elapsed().as_millis() as u64,
            format!("{}: {}", fail_prefix, e),
        )),
    }
}

/// Tests connectivity to an AI provider while enforcing Air-Gapped Policy.
pub async fn test_connection(req: AiTestConnectionRequest) -> AiTestConnectionResponse {
    invalidate_local_model_cache(Some(&req.base_url));
    match fetch_models_endpoint(
        &req.provider_id,
        &req.base_url,
        req.api_key,
        req.provider_headers.as_ref(),
        "Connection failed",
    )
    .await
    {
        Ok((resp, latency_ms)) => {
            let message = if is_lmstudio_provider(&req.provider_id, &req.base_url) {
                let loaded = resp
                    .json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|json| parse_lmstudio_loaded_model(&json));
                match loaded {
                    Some(model_id) => format!(
                        "Connected to LM Studio • Active model: {} ({}ms)",
                        model_id, latency_ms
                    ),
                    None => format!(
                        "Connected to LM Studio • No model loaded yet ({}ms)",
                        latency_ms
                    ),
                }
            } else {
                format!("Connected successfully ({}ms)", latency_ms)
            };
            AiTestConnectionResponse {
                success: true,
                latency_ms,
                message: Some(message),
                error: None,
            }
        }
        Err((latency_ms, error)) => AiTestConnectionResponse {
            success: false,
            latency_ms,
            message: None,
            error: Some(error),
        },
    }
}

pub fn parse_listed_models_payload(payload: &serde_json::Value) -> Vec<AiListedModelInfo> {
    let items = payload
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| payload.get("models").and_then(|v| v.as_array()))
        .or_else(|| payload.as_array());
    let Some(items) = items else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for item in items {
        let Some(raw_id) = item
            .get("id")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let clean_id = raw_id.strip_prefix("models/").unwrap_or(raw_id).to_string();
        if !seen.insert(clean_id.clone()) {
            continue;
        }
        let name = item
            .get("name")
            .or_else(|| item.get("display_name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(160).collect());
        let context_length = item
            .get("context_length")
            .or_else(|| item.get("max_context_length"))
            .and_then(|v| v.as_u64())
            .map(|v| v as usize);
        models.push(AiListedModelInfo {
            id: clean_id,
            name,
            description,
            context_length,
        });
    }
    models
}

/// Fetches the live model catalog from an AI provider while enforcing Air-Gapped Policy.
pub async fn list_models(req: AiListModelsRequest) -> AiListModelsResponse {
    match fetch_models_endpoint(
        &req.provider_id,
        &req.base_url,
        req.api_key,
        req.provider_headers.as_ref(),
        "Failed to fetch models",
    )
    .await
    {
        Ok((resp, _)) => match resp.json::<serde_json::Value>().await {
            Ok(json) => AiListModelsResponse {
                success: true,
                models: parse_listed_models_payload(&json),
                error: None,
            },
            Err(e) => AiListModelsResponse {
                success: false,
                models: Vec::new(),
                error: Some(format!("Failed to parse models list: {}", e)),
            },
        },
        Err((_, error)) => AiListModelsResponse {
            success: false,
            models: Vec::new(),
            error: Some(error),
        },
    }
}
