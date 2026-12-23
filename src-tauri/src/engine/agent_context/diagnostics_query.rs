use super::types::{MissingMemberQuery, MAX_CONTEXT_DIAGNOSTICS};
use crate::engine::diagnostics::{DiagnosticReport, DiagnosticSeverity};
use std::collections::HashSet;

pub(crate) fn clean_cpp_class_name(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_start_matches("class ")
        .trim_start_matches("struct ")
        .trim_start_matches("const ")
        .trim_end_matches('&')
        .trim_end_matches('*')
        .trim();
    let no_template = trimmed.split('<').next().unwrap_or(trimmed).trim();
    no_template
        .rsplit("::")
        .next()
        .unwrap_or(no_template)
        .trim()
        .to_string()
}

fn extract_quoted_value(haystack: &str, marker: &str) -> Option<String> {
    let idx = haystack.find(marker)?;
    let rest = &haystack[idx + marker.len()..];
    let end = rest.find('\'')?;
    let val = rest[..end].trim();
    (!val.is_empty()).then(|| val.to_string())
}

pub(super) fn extract_missing_member_queries(report: &DiagnosticReport) -> Vec<MissingMemberQuery> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for diag in report
        .diagnostics
        .iter()
        .filter(|d| d.severity == DiagnosticSeverity::Error)
        .take(MAX_CONTEXT_DIAGNOSTICS)
    {
        let msg = &diag.message;
        let compiler_suggestion = extract_quoted_value(msg, "did you mean '").or_else(|| {
            diag.notes
                .iter()
                .find_map(|n| extract_quoted_value(n, "did you mean '"))
        });

        let mut parsed: Option<(Option<String>, String)> = None;

        // `'class SX1278' has no member named 'setPacketReceivedAction'`
        // `'struct ConfigLoRa_t' has no member named 'foo'`
        // `'SX1278' has no member named 'setPacketReceivedAction'`
        if let Some(mem_idx) = msg.find("has no member named '") {
            let after_mem = &msg[mem_idx + "has no member named '".len()..];
            if let Some(mem_end) = after_mem.find('\'') {
                let member = after_mem[..mem_end].trim().to_string();
                let before = &msg[..mem_idx];
                let class_name = before
                    .rfind('\'')
                    .and_then(|q_end| {
                        before[..q_end]
                            .rfind('\'')
                            .map(|q_start| clean_cpp_class_name(&before[q_start + 1..q_end]))
                    })
                    .filter(|s| !s.is_empty());
                if !member.is_empty() {
                    parsed = Some((class_name, member));
                }
            }
        } else if let Some(mem_idx) = msg.find("no member named '") {
            // Clang: `no member named 'setPacketReceivedAction' in 'SX1278'`
            let after_mem = &msg[mem_idx + "no member named '".len()..];
            if let Some(mem_end) = after_mem.find('\'') {
                let member = after_mem[..mem_end].trim().to_string();
                let rest = &after_mem[mem_end + 1..];
                let class_name = extract_quoted_value(rest, "in '")
                    .map(|c| clean_cpp_class_name(&c))
                    .filter(|s| !s.is_empty());
                if !member.is_empty() {
                    parsed = Some((class_name, member));
                }
            }
        }

        if let Some((class_name, member_name)) = parsed {
            let key = (class_name.clone(), member_name.clone());
            if seen.insert(key) {
                out.push(MissingMemberQuery {
                    class_name,
                    member_name,
                    compiler_suggestion,
                });
            }
        }
    }

    out
}

pub(super) fn extract_symbol_queries_from_diagnostics(report: &DiagnosticReport) -> Vec<String> {
    let mut queries = Vec::new();
    let mut seen = HashSet::new();

    let mut push_query = |q: String| {
        let trimmed = q.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            queries.push(trimmed);
        }
    };

    for diag in report
        .diagnostics
        .iter()
        .filter(|d| d.severity == DiagnosticSeverity::Error)
        .take(MAX_CONTEXT_DIAGNOSTICS)
    {
        let msg = &diag.message;

        // `no matching function for call to 'SX1278::begin(...)'`
        if let Some(idx) = msg.find("no matching function for call to '") {
            let rest = &msg[idx + "no matching function for call to '".len()..];
            if let Some(end) = rest.find('(').or_else(|| rest.find('\'')) {
                push_query(rest[..end].to_string());
            }
        }

        // `'class SX1278' has no member named 'setPacketMode'`
        if let Some(class_idx) = msg.find("'class ") {
            let after_class = &msg[class_idx + "'class ".len()..];
            if let Some(class_end) = after_class.find('\'') {
                let class_name = clean_cpp_class_name(&after_class[..class_end]);
                if let Some(mem_idx) = after_class.find("has no member named '") {
                    let after_mem = &after_class[mem_idx + "has no member named '".len()..];
                    if let Some(mem_end) = after_mem.find('\'') {
                        let mem = after_mem[..mem_end].trim();
                        push_query(format!("{}::{}", class_name, mem));
                    }
                } else {
                    push_query(class_name);
                }
            }
        }

        // `'Foo' was not declared in this scope`
        if let Some(idx) = msg.find("' was not declared in this scope") {
            let prefix = &msg[..idx];
            if let Some(start) = prefix.rfind('\'') {
                push_query(prefix[start + 1..].to_string());
            }
        }
    }

    queries
}

pub(super) fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

pub(crate) fn contains_ident(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let bytes = haystack.as_bytes();
    let nlen = needle.len();
    let mut start = 0usize;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0 || !is_ident_char(bytes[abs - 1]);
        let after_idx = abs + nlen;
        let after_ok = after_idx >= bytes.len() || !is_ident_char(bytes[after_idx]);
        if before_ok && after_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

pub(crate) fn extract_declaration_and_docs(lines: &[&str], idx: usize) -> (String, Option<String>) {
    let mut decl_parts = Vec::new();
    for line in lines.iter().skip(idx).take(6) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        decl_parts.push(trimmed);
        if trimmed.contains(';') || trimmed.contains('{') {
            break;
        }
    }
    let declaration = decl_parts.join(" ");

    let mut doc_lines = Vec::new();
    let mut cur = idx;
    while cur > 0 && doc_lines.len() < 8 {
        cur -= 1;
        let t = lines[cur].trim();
        if t.starts_with("///")
            || t.starts_with("//!")
            || t.starts_with('*')
            || t.starts_with("/**")
            || t.starts_with("*/")
            || t.starts_with("//")
        {
            doc_lines.push(t);
        } else {
            break;
        }
    }
    doc_lines.reverse();
    let docs_excerpt = if doc_lines.is_empty() {
        None
    } else {
        Some(doc_lines.join("\n"))
    };

    (declaration, docs_excerpt)
}
