use crate::engine::ai::AiTokenUsage;

#[derive(Default)]
pub(super) struct PartialStreamToolCall {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) args_buf: String,
    pub(super) args_value: Option<serde_json::Value>,
    pub(super) extra_content: Option<serde_json::Value>,
    pub(super) emitted_name: bool,
}

pub(super) fn merge_extra_content(
    existing: &mut Option<serde_json::Value>,
    incoming: serde_json::Value,
) {
    match existing {
        Some(serde_json::Value::Object(dst)) => {
            if let Some(src) = incoming.as_object() {
                for (k, v) in src {
                    if let (Some(dst_sub), Some(src_sub)) = (
                        dst.get_mut(k).and_then(|x| x.as_object_mut()),
                        v.as_object(),
                    ) {
                        for (sk, sv) in src_sub {
                            dst_sub.insert(sk.clone(), sv.clone());
                        }
                    } else {
                        dst.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        _ => *existing = Some(incoming),
    }
}

#[derive(Default)]
pub(super) struct AnthropicStreamUsage {
    seen: bool,
    input_tokens: u64,
    output_tokens: u64,
    cached_tokens: Option<u64>,
    cache_creation_tokens: Option<u64>,
}

impl AnthropicStreamUsage {
    pub(super) fn merge_usage_object(
        &mut self,
        usage_obj: &serde_json::Map<String, serde_json::Value>,
    ) {
        self.seen = true;
        if let Some(v) = usage_obj.get("input_tokens").and_then(|v| v.as_u64()) {
            self.input_tokens = v;
        }
        if let Some(v) = usage_obj.get("output_tokens").and_then(|v| v.as_u64()) {
            self.output_tokens = v;
        }
        if let Some(v) = usage_obj
            .get("cache_read_input_tokens")
            .and_then(|v| v.as_u64())
        {
            self.cached_tokens = Some(v);
        }
        if let Some(v) = usage_obj
            .get("cache_creation_input_tokens")
            .and_then(|v| v.as_u64())
        {
            self.cache_creation_tokens = Some(v);
        }
    }

    pub(super) fn to_usage(&self) -> Option<AiTokenUsage> {
        if !self.seen {
            return None;
        }
        Some(super::super::response::build_anthropic_usage(
            Some(self.input_tokens),
            Some(self.output_tokens),
            self.cached_tokens,
            self.cache_creation_tokens,
        ))
    }
}
