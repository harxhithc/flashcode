use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::endpoints::normalize_base_url;

pub(super) const MAX_QUIRK_DOWNGRADE_PASSES: usize = 2;
/// Per-(provider_id, normalized_base_url, model) negative capability cache recording
/// optional request kwargs rejected with HTTP 400 by a server.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EndpointQuirks {
    pub rejects_chat_template_kwargs: bool,
    pub rejects_reasoning_effort: bool,
    pub rejects_stream_options: bool,
    pub rejects_think: bool,
    pub rejects_include_reasoning: bool,
    pub rejects_reasoning_object: bool,
    pub rejects_reasoning_format: bool,
}

type QuirkCacheKey = (String, String, String);

static PROVIDER_QUIRKS_CACHE: OnceLock<Mutex<HashMap<QuirkCacheKey, EndpointQuirks>>> =
    OnceLock::new();

fn quirks_cache_map() -> &'static Mutex<HashMap<QuirkCacheKey, EndpointQuirks>> {
    PROVIDER_QUIRKS_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn quirk_cache_key(provider_id: &str, base_url: &str, model: &str) -> QuirkCacheKey {
    (
        provider_id.trim().to_ascii_lowercase(),
        normalize_base_url(base_url),
        model.trim().to_ascii_lowercase(),
    )
}

pub fn get_endpoint_quirks(provider_id: &str, base_url: &str, model: &str) -> EndpointQuirks {
    let key = quirk_cache_key(provider_id, base_url, model);
    quirks_cache_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
        .unwrap_or_default()
}

pub fn record_endpoint_quirks(
    provider_id: &str,
    base_url: &str,
    model: &str,
    update: impl FnOnce(&mut EndpointQuirks),
) {
    let key = quirk_cache_key(provider_id, base_url, model);
    let mut guard = quirks_cache_map().lock().unwrap_or_else(|e| e.into_inner());
    let entry = guard.entry(key).or_default();
    update(entry);
}

pub fn clear_provider_quirks_cache() {
    quirks_cache_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
}

impl EndpointQuirks {
    pub(super) fn merge_from(&mut self, other: &EndpointQuirks) {
        self.rejects_chat_template_kwargs |= other.rejects_chat_template_kwargs;
        self.rejects_reasoning_effort |= other.rejects_reasoning_effort;
        self.rejects_stream_options |= other.rejects_stream_options;
        self.rejects_think |= other.rejects_think;
        self.rejects_include_reasoning |= other.rejects_include_reasoning;
        self.rejects_reasoning_object |= other.rejects_reasoning_object;
        self.rejects_reasoning_format |= other.rejects_reasoning_format;
    }
}

pub fn apply_quirks_to_body(body: &mut serde_json::Value, quirks: &EndpointQuirks) -> bool {
    let Some(obj) = body.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    for (flag, key) in [
        (quirks.rejects_chat_template_kwargs, "chat_template_kwargs"),
        (quirks.rejects_reasoning_effort, "reasoning_effort"),
        (quirks.rejects_stream_options, "stream_options"),
        (quirks.rejects_think, "think"),
        (quirks.rejects_include_reasoning, "include_reasoning"),
        (quirks.rejects_reasoning_object, "reasoning"),
        (quirks.rejects_reasoning_format, "reasoning_format"),
    ] {
        if flag && obj.remove(key).is_some() {
            changed = true;
        }
    }
    changed
}

pub(super) fn detect_rejected_quirk_fields(
    status_code: u16,
    raw_body: &str,
    body: &serde_json::Value,
) -> Option<EndpointQuirks> {
    if status_code != 400 {
        return None;
    }
    let has_ctk = body.get("chat_template_kwargs").is_some();
    let has_re = body.get("reasoning_effort").is_some();
    let has_so = body.get("stream_options").is_some();
    let has_think = body.get("think").is_some();
    let has_ir = body.get("include_reasoning").is_some();
    let has_ro = body.get("reasoning").is_some();
    let has_rf = body.get("reasoning_format").is_some();
    if !has_ctk && !has_re && !has_so && !has_think && !has_ir && !has_ro && !has_rf {
        return None;
    }

    let lower = raw_body.to_ascii_lowercase();
    let mentions_reasoning_effort = lower.contains("reasoning_effort")
        || lower.contains("reasoning effort")
        || lower.contains("reasoning.effort")
        || lower.contains("thinking level")
        || lower.contains("thinking_level");
    let mentions_include_reasoning = lower.contains("include_reasoning");
    let mentions_reasoning_format = lower.contains("reasoning_format");
    let mentions_reasoning_obj = !mentions_reasoning_effort
        && !mentions_include_reasoning
        && !mentions_reasoning_format
        && (lower.contains("\"reasoning\"")
            || lower.contains("'reasoning'")
            || lower.contains("reasoning."));
    let looks_like_param_rejection = lower.contains("unrecognized")
        || lower.contains("extra inputs")
        || lower.contains("extra_forbidden")
        || lower.contains("unknown field")
        || lower.contains("unknown parameter")
        || lower.contains("invalid parameter")
        || lower.contains("unsupported")
        || lower.contains("not supported")
        || lower.contains("not permitted")
        || lower.contains("unexpected keyword")
        || lower.contains("chat_template_kwargs")
        || mentions_reasoning_effort
        || mentions_include_reasoning
        || mentions_reasoning_format
        || mentions_reasoning_obj
        || lower.contains("stream_options")
        || (has_think
            && (lower.contains("\"think\"")
                || lower.contains("'think'")
                || lower.contains(" think")));
    if !looks_like_param_rejection {
        return None;
    }

    let mut detected = EndpointQuirks::default();
    let mut matched_named = false;
    if has_ctk && lower.contains("chat_template_kwargs") {
        detected.rejects_chat_template_kwargs = true;
        matched_named = true;
    }
    if has_re && mentions_reasoning_effort {
        detected.rejects_reasoning_effort = true;
        matched_named = true;
    }
    if has_ir && mentions_include_reasoning {
        detected.rejects_include_reasoning = true;
        matched_named = true;
    }
    if has_rf && mentions_reasoning_format {
        detected.rejects_reasoning_format = true;
        matched_named = true;
    }
    if has_ro && mentions_reasoning_obj {
        detected.rejects_reasoning_object = true;
        matched_named = true;
    }
    if has_so && lower.contains("stream_options") {
        detected.rejects_stream_options = true;
        matched_named = true;
    }
    if has_think
        && (lower.contains("\"think\"") || lower.contains("'think'") || lower.contains(" think"))
    {
        detected.rejects_think = true;
        matched_named = true;
    }

    if !matched_named {
        if has_ctk {
            detected.rejects_chat_template_kwargs = true;
        } else if has_so {
            detected.rejects_stream_options = true;
        } else if has_think {
            detected.rejects_think = true;
        } else if has_ir {
            detected.rejects_include_reasoning = true;
        } else if has_rf {
            detected.rejects_reasoning_format = true;
        } else if has_ro {
            detected.rejects_reasoning_object = true;
        } else if has_re {
            detected.rejects_reasoning_effort = true;
        }
    }

    Some(detected)
}
