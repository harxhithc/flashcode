pub(super) fn extract_billion_params(model: &str) -> Option<f32> {
    let lower = model.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b != b'b' || idx == 0 {
            continue;
        }
        let next_ok = idx + 1 == bytes.len()
            || matches!(bytes[idx + 1], b':' | b'-' | b'_' | b'/' | b' ' | b'.');
        if !next_ok {
            continue;
        }
        let mut start = idx;
        while start > 0 && (bytes[start - 1].is_ascii_digit() || bytes[start - 1] == b'.') {
            start -= 1;
        }
        if start == idx {
            continue;
        }
        let prefix_ok =
            start == 0 || matches!(bytes[start - 1], b':' | b'-' | b'_' | b'/' | b' ' | b'.');
        if !prefix_ok {
            continue;
        }
        if let Ok(val) = lower[start..idx].parse::<f32>() {
            if val.is_finite() && val > 0.0 {
                return Some(val);
            }
        }
    }
    None
}

pub(super) fn model_supports_vision(provider_id: &str, model: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() {
        return false;
    }
    if (p == "anthropic" || p == "claude") && m.starts_with("claude-") {
        return true;
    }
    if p == "gemini" && m.starts_with("gemini-") {
        return true;
    }
    const PATTERNS: [&str; 29] = [
        "vision",
        "-vl",
        "vl-",
        "pixtral",
        "llava",
        "bakllava",
        "moondream",
        "minicpm-v",
        "gpt-4o",
        "gpt-4-turbo",
        "gpt-4.1",
        "gpt-4.5",
        "o1",
        "o3",
        "o4",
        "gemini-1.5",
        "gemini-2",
        "gemini-3",
        "claude-3",
        "claude-sonnet-4",
        "claude-opus-4",
        "claude-haiku-4",
        "llama-4",
        "gemma-3",
        "gemma3",
        "qwen2.5-vl",
        "qwen3.5",
        "qwen3-vl",
        "qwen3.5-vl",
    ];
    PATTERNS.iter().any(|pat| m.contains(pat))
}

/// Returns `true` for hybrid-thinking / reasoning model families that accept
/// explicit thinking toggles or reasoning-effort controls.
pub fn is_hybrid_thinking_model(base_model: &str) -> bool {
    let lower = base_model.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if name.is_empty() {
        return false;
    }
    if name.starts_with("o1")
        || name.starts_with("o3")
        || name.starts_with("o4")
        || name.starts_with("gpt-5")
    {
        return true;
    }
    const HYBRID_PATTERNS: [&str; 16] = [
        "qwen3",
        "qwen3.5",
        "qwq",
        "deepseek-r1",
        "deepseek-reasoner",
        "deepseek-v4",
        "gpt-oss",
        "glm-4.5",
        "glm-z1",
        "kimi-k2-thinking",
        "gemini-2.5",
        "gemini-3",
        "gemini-4",
        "nemotron-3",
        "nemotron-super",
        "nemotron-ultra",
    ];
    HYBRID_PATTERNS.iter().any(|pat| name.contains(pat))
}

pub fn is_openrouter_endpoint(provider_id: &str, base_url: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    p == "openrouter" || u.contains("openrouter.ai")
}

pub fn is_lmstudio_endpoint(provider_id: &str, base_url: &str) -> bool {
    provider_id.trim().eq_ignore_ascii_case("lmstudio")
        || base_url.to_ascii_lowercase().contains(":1234")
}

pub fn is_vllm_endpoint(provider_id: &str, base_url: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    is_lmstudio_endpoint(&p, &u)
        || p == "vllm"
        || u.contains("vllm")
        || u.contains(":8000")
        || u.contains(":8001")
}

pub fn is_gemini_endpoint(provider_id: &str, base_url: &str, base_model: &str) -> bool {
    if is_openrouter_endpoint(provider_id, base_url) {
        return false;
    }
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    p == "gemini"
        || u.contains("generativelanguage.googleapis.com")
        || base_model.starts_with("gemini-")
}

pub fn is_groq_endpoint(provider_id: &str, base_url: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    p == "groq" || u.contains("api.groq.com")
}

pub fn is_ollama_endpoint(provider_id: &str, base_url: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    p == "ollama" || u.contains("11434")
}

pub fn is_anthropic_endpoint(provider_id: &str, base_url: &str, base_model: &str) -> bool {
    if is_openrouter_endpoint(provider_id, base_url) {
        return false;
    }
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    p == "anthropic"
        || p == "claude"
        || u.contains("anthropic.com")
        || base_model.starts_with("claude-")
}

/// Returns `true` for OpenAI o-series reasoning models (`o1`, `o3`, `o4`) on OpenAI
/// endpoints (excluding Groq, Gemini, OpenRouter, vLLM, Ollama, and Anthropic).
pub fn is_openai_reasoning_model(provider_id: &str, base_url: &str, model: &str) -> bool {
    let p = provider_id.trim().to_ascii_lowercase();
    let u = base_url.trim().to_ascii_lowercase();
    let m = model.trim().to_ascii_lowercase();
    let base_model = m.rsplit('/').next().unwrap_or(&m);
    if is_openrouter_endpoint(&p, &u)
        || is_anthropic_endpoint(&p, &u, base_model)
        || is_ollama_endpoint(&p, &u)
        || p == "local"
        || is_groq_endpoint(&p, &u)
        || is_gemini_endpoint(&p, &u, base_model)
        || is_vllm_endpoint(&p, &u)
    {
        return false;
    }
    if p != "openai" && !u.contains("api.openai.com") {
        return false;
    }
    base_model.starts_with("o1")
        || base_model.starts_with("o3")
        || base_model.starts_with("o4")
        || base_model.starts_with("gpt-5")
}

pub fn model_supports_reasoning_effort(
    provider_id: &str,
    base_url: &str,
    base_model: &str,
) -> bool {
    if is_openrouter_endpoint(provider_id, base_url) {
        let clean_base = base_model.split(':').next().unwrap_or(base_model);
        return clean_base.starts_with("o1")
            || clean_base.starts_with("o3")
            || clean_base.starts_with("o4")
            || clean_base.starts_with("gpt-5")
            || clean_base.starts_with("gemini-2.5")
            || clean_base.starts_with("gemini-3")
            || clean_base.starts_with("gemini-4")
            || clean_base.starts_with("gpt-oss-")
            || clean_base.starts_with("deepseek-r1")
            || clean_base.starts_with("deepseek-reasoner")
            || clean_base.starts_with("deepseek-v4")
            || clean_base.starts_with("qwen3")
            || clean_base.starts_with("qwq")
            || clean_base.starts_with("glm-4.5")
            || clean_base.starts_with("glm-z1")
            || clean_base.starts_with("kimi-k2-thinking")
            || clean_base.starts_with("claude-3-7")
            || clean_base.starts_with("claude-sonnet-4")
            || clean_base.starts_with("claude-opus-4")
            || clean_base.starts_with("claude-haiku-4");
    }
    if is_groq_endpoint(provider_id, base_url) {
        return base_model.starts_with("gpt-oss-")
            || base_model.starts_with("qwen3")
            || base_model.starts_with("qwq")
            || base_model.starts_with("deepseek-r1");
    }
    if is_gemini_endpoint(provider_id, base_url, base_model) {
        return base_model.starts_with("gemini-2.5")
            || base_model.starts_with("gemini-3")
            || base_model.starts_with("gemini-4");
    }
    if provider_id.trim().eq_ignore_ascii_case("openai")
        || base_url.to_ascii_lowercase().contains("api.openai.com")
    {
        return base_model.starts_with("o1")
            || base_model.starts_with("o3")
            || base_model.starts_with("o4")
            || base_model.starts_with("gpt-5");
    }
    false
}
