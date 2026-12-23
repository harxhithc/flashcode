use std::time::Duration;

use crate::engine::http::load_policy_async;
use crate::engine::policy::validate_ai_endpoint_against_policy;

use super::super::endpoints::{build_models_url, is_lmstudio_provider};
use super::{parse_v1_models_snapshot, LocalModelSnapshot};

fn build_lmstudio_native_models_url(base_url: &str, api_version: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let root = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
    format!("{}/api/{}/models", root, api_version)
}

fn merge_common_lmstudio_caps(snap: &mut LocalModelSnapshot, item: &serde_json::Value) {
    if snap.supports_vision.is_none() {
        snap.supports_vision = item
            .get("capabilities")
            .and_then(|c| c.get("vision"))
            .and_then(|v| v.as_bool())
            .or_else(|| (item.get("type").and_then(|v| v.as_str()) == Some("vlm")).then_some(true));
    }
    if snap.supports_tools.is_none() {
        snap.supports_tools = item
            .get("capabilities")
            .and_then(|c| c.get("trained_for_tool_use"))
            .and_then(|v| v.as_bool())
            .or_else(|| {
                item.get("capabilities")
                    .and_then(|c| c.as_array())
                    .map(|arr| arr.iter().any(|x| x.as_str() == Some("tool_use")))
            });
    }
}

fn merge_lmstudio_native_metadata(snap: &mut LocalModelSnapshot, json: &serde_json::Value) {
    let target = snap.resolved_model.as_deref();
    if let Some(models) = json.get("models").and_then(|v| v.as_array()) {
        let pick = models
            .iter()
            .find(|item| {
                let is_loaded = item
                    .get("loaded_instances")
                    .and_then(|v| v.as_array())
                    .is_some_and(|arr| !arr.is_empty());
                let key_match = target.is_some_and(|t| {
                    item.get("key").and_then(|v| v.as_str()) == Some(t)
                        || item
                            .get("loaded_instances")
                            .and_then(|v| v.as_array())
                            .is_some_and(|arr| {
                                arr.iter()
                                    .any(|inst| inst.get("id").and_then(|v| v.as_str()) == Some(t))
                            })
                });
                is_loaded && (target.is_none() || key_match)
            })
            .or_else(|| {
                models.iter().find(|item| {
                    target.is_some_and(|t| item.get("key").and_then(|v| v.as_str()) == Some(t))
                })
            })
            .or_else(|| {
                models
                    .iter()
                    .find(|item| item.get("type").and_then(|v| v.as_str()) != Some("embedding"))
            });
        if let Some(item) = pick {
            if snap.resolved_model.is_none() {
                snap.resolved_model = item
                    .get("loaded_instances")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|inst| inst.get("id").and_then(|v| v.as_str()))
                    .or_else(|| item.get("key").and_then(|v| v.as_str()))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
            }
            if snap.context_length.is_none() {
                snap.context_length = item
                    .get("loaded_instances")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|inst| inst.get("config"))
                    .and_then(|cfg| cfg.get("context_length"))
                    .and_then(|v| v.as_u64())
                    .or_else(|| item.get("max_context_length").and_then(|v| v.as_u64()))
                    .map(|v| v as usize);
            }
            merge_common_lmstudio_caps(snap, item);
        }
        return;
    }

    let list = json
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| json.as_array());
    if let Some(items) = list {
        let pick = items
            .iter()
            .find(|item| {
                let id_match =
                    target.is_some_and(|t| item.get("id").and_then(|v| v.as_str()) == Some(t));
                let loaded = item.get("state").and_then(|v| v.as_str()) == Some("loaded");
                id_match || (target.is_none() && loaded)
            })
            .or_else(|| {
                items
                    .iter()
                    .find(|item| item.get("state").and_then(|v| v.as_str()) == Some("loaded"))
            });
        if let Some(item) = pick {
            if snap.resolved_model.is_none() {
                snap.resolved_model = item
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
            }
            if snap.context_length.is_none() {
                snap.context_length = item
                    .get("loaded_context_length")
                    .or_else(|| item.get("max_context_length"))
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize);
            }
            merge_common_lmstudio_caps(snap, item);
        }
    }
}

async fn probe_lmstudio_native_metadata(
    client: &reqwest::Client,
    base_url: &str,
    api_key: Option<&str>,
    policy: &crate::engine::policy::GovernancePolicy,
    snap: &mut LocalModelSnapshot,
) {
    let mut got_404_count = 0usize;
    for version in ["v1", "v0"] {
        let url = build_lmstudio_native_models_url(base_url, version);
        if validate_ai_endpoint_against_policy(&url, policy).is_err() {
            return;
        }
        let mut builder = client
            .get(&url)
            .timeout(Duration::from_millis(1200))
            .header("Content-Type", "application/json");
        if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
            builder = builder.header("Authorization", format!("Bearer {}", key));
        }
        match builder.send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    merge_lmstudio_native_metadata(snap, &json);
                    return;
                }
            }
            Ok(resp) if resp.status().as_u16() == 404 => {
                got_404_count += 1;
            }
            _ => return,
        }
    }
    if got_404_count == 2 {
        snap.native_probe_unsupported = true;
    }
}

pub(super) async fn probe_local_model_uncached(
    client: &reqwest::Client,
    provider_id: &str,
    base_url: &str,
    api_key: Option<&str>,
    skip_native_probe: bool,
) -> Option<LocalModelSnapshot> {
    let models_url = build_models_url(base_url);
    let policy = load_policy_async().await;
    if validate_ai_endpoint_against_policy(&models_url, &policy).is_err() {
        return None;
    }
    let mut builder = client
        .get(&models_url)
        .timeout(Duration::from_secs(2))
        .header("Content-Type", "application/json");
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        builder = builder.header("Authorization", format!("Bearer {}", key));
    }
    let resp = builder.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    let mut snap = parse_v1_models_snapshot(&json);

    if is_lmstudio_provider(provider_id, base_url) && !skip_native_probe {
        probe_lmstudio_native_metadata(client, base_url, api_key, &policy, &mut snap).await;
    }
    Some(snap)
}
