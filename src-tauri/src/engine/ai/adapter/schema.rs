use super::types::{ProviderCapabilities, SchemaComplexity};
use super::CORE_PRIORITY_TOOLS;

fn compact_schema_description(raw: &str, max_chars: usize) -> String {
    let normalized: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let first_sentence = normalized
        .split_once(". ")
        .map(|(head, _)| head)
        .unwrap_or(&normalized);
    if first_sentence.chars().count() <= max_chars {
        return first_sentence.to_string();
    }
    let truncated: String = first_sentence
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    format!("{}…", truncated.trim_end())
}

fn sanitize_schema_node(val: &mut serde_json::Value, complexity: SchemaComplexity) {
    let Some(obj) = val.as_object_mut() else {
        return;
    };
    if complexity != SchemaComplexity::Full {
        obj.remove("$schema");
        obj.remove("additionalProperties");
    }
    if complexity == SchemaComplexity::Simple {
        obj.remove("default");
        obj.remove("examples");
        if let Some(desc) = obj
            .get("description")
            .and_then(|v| v.as_str())
            .map(|s| compact_schema_description(s, 56))
        {
            obj.insert("description".to_string(), serde_json::Value::String(desc));
        }
        if let Some(any_of) = obj.remove("anyOf").or_else(|| obj.remove("oneOf")) {
            if let Some(first) = any_of.as_array().and_then(|arr| arr.first()) {
                if let Some(first_obj) = first.as_object() {
                    for (k, v) in first_obj {
                        obj.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                }
            }
        }
    }
    if let Some(props) = obj.get_mut("properties").and_then(|p| p.as_object_mut()) {
        for prop_val in props.values_mut() {
            sanitize_schema_node(prop_val, complexity);
        }
    }
    if let Some(items) = obj.get_mut("items") {
        sanitize_schema_node(items, complexity);
    }
}

pub(super) fn extract_tool_name(tool: &serde_json::Value) -> Option<&str> {
    tool.get("function")
        .and_then(|f| f.get("name"))
        .and_then(|n| n.as_str())
        .or_else(|| tool.get("name").and_then(|n| n.as_str()))
}

pub fn adapt_tools_for_capabilities(
    mut tools: Vec<serde_json::Value>,
    caps: &ProviderCapabilities,
) -> Vec<serde_json::Value> {
    if !caps.supports_native_tools || caps.max_tools == 0 {
        return Vec::new();
    }

    if tools.len() > caps.max_tools {
        let mut prioritized: Vec<(usize, serde_json::Value)> = Vec::new();
        let mut rest = Vec::new();
        for tool in tools.into_iter() {
            let core_pos = extract_tool_name(&tool)
                .and_then(|name| CORE_PRIORITY_TOOLS.iter().position(|&c| c == name));
            if let Some(pos) = core_pos {
                prioritized.push((pos, tool));
            } else {
                rest.push(tool);
            }
        }
        prioritized.sort_by_key(|(pos, _)| *pos);
        let mut ordered: Vec<serde_json::Value> =
            prioritized.into_iter().map(|(_, tool)| tool).collect();
        ordered.extend(rest);
        ordered.truncate(caps.max_tools);
        tools = ordered;
    }

    if caps.schema_complexity != SchemaComplexity::Full {
        for tool in &mut tools {
            if caps.schema_complexity == SchemaComplexity::Simple {
                if let Some(fn_obj) = tool.get_mut("function").and_then(|f| f.as_object_mut()) {
                    if let Some(desc) = fn_obj
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(|s| compact_schema_description(s, 90))
                    {
                        fn_obj.insert("description".to_string(), serde_json::Value::String(desc));
                    }
                } else if let Some(obj) = tool.as_object_mut() {
                    if let Some(desc) = obj
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(|s| compact_schema_description(s, 90))
                    {
                        obj.insert("description".to_string(), serde_json::Value::String(desc));
                    }
                }
            }
            if let Some(params) = tool
                .get_mut("function")
                .and_then(|f| f.get_mut("parameters"))
            {
                sanitize_schema_node(params, caps.schema_complexity);
            } else if let Some(schema) = tool.get_mut("input_schema") {
                sanitize_schema_node(schema, caps.schema_complexity);
            }
        }
    }

    tools
}
