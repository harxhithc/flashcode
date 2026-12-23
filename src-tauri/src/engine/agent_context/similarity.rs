use super::cpp_params::extract_ident_tokens;
use super::cpp_symbols::{class_hierarchy_chain, parse_class_decl_header};
use super::diagnostics_query::{extract_declaration_and_docs, extract_missing_member_queries};
use super::types::{
    CachedHeader, SymbolReplacementCandidate, SymbolReplacementHint, MAX_REPLACEMENT_HINTS,
    MAX_SUGGESTIONS_PER_HINT,
};
use crate::engine::diagnostics::DiagnosticReport;
use std::collections::{HashMap, HashSet};

fn split_identifier_tokens(ident: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = ident.chars().collect();
    let mut cur = String::new();

    for i in 0..chars.len() {
        let c = chars[i];
        if c == '_' || c == '-' {
            if !cur.is_empty() {
                tokens.push(cur.to_ascii_lowercase());
                cur.clear();
            }
            continue;
        }
        if !cur.is_empty() {
            let prev = chars[i - 1];
            let next_is_lower = i + 1 < chars.len() && chars[i + 1].is_ascii_lowercase();
            let boundary = (c.is_ascii_uppercase() && (prev.is_ascii_lowercase() || next_is_lower))
                || (c.is_ascii_digit() && !prev.is_ascii_digit())
                || (!c.is_ascii_digit() && prev.is_ascii_digit());
            if boundary {
                tokens.push(cur.to_ascii_lowercase());
                cur.clear();
            }
        }
        cur.push(c);
    }
    if !cur.is_empty() {
        tokens.push(cur.to_ascii_lowercase());
    }
    tokens
}

fn semantic_token_cluster(token: &str) -> Option<&'static str> {
    match token {
        "packet" | "received" | "sent" | "rx" | "tx" | "dio" | "dio0" | "dio1" | "dio2"
        | "interrupt" | "irq" | "flag" | "event" | "status" => Some("irq_packet"),
        "action" | "callback" | "handler" | "isr" | "hook" | "func" => Some("callback"),
        "begin" | "init" | "setup" | "config" | "cfg" | "settings" | "params" => Some("config"),
        "rssi" | "snr" | "freq" | "frequency" | "power" | "bw" | "bandwidth" | "sf"
        | "spreading" | "cr" | "coding" | "sync" | "preamble" | "gain" | "crc" => Some("rf_param"),
        "read" | "recv" | "receive" | "get" | "fetch" => Some("read"),
        "write" | "send" | "transmit" | "start" | "set" => Some("write"),
        _ => None,
    }
}

fn bigram_dice_similarity(a: &str, b: &str) -> f64 {
    let al = a.to_ascii_lowercase();
    let bl = b.to_ascii_lowercase();
    let ab: Vec<u8> = al.bytes().collect();
    let bb: Vec<u8> = bl.bytes().collect();
    if ab.len() < 2 || bb.len() < 2 {
        return if al == bl { 1.0 } else { 0.0 };
    }
    let a_grams: HashSet<(u8, u8)> = ab.windows(2).map(|w| (w[0], w[1])).collect();
    let b_grams: HashSet<(u8, u8)> = bb.windows(2).map(|w| (w[0], w[1])).collect();
    let inter = a_grams.intersection(&b_grams).count();
    (2.0 * inter as f64) / (a_grams.len() + b_grams.len()) as f64
}

pub(crate) fn score_member_similarity(
    removed: &str,
    candidate: &str,
    candidate_docs: Option<&str>,
    compiler_suggestion: Option<&str>,
) -> i32 {
    if removed.eq_ignore_ascii_case(candidate) {
        return -1;
    }

    let mut score = 0i32;
    if compiler_suggestion.is_some_and(|s| s.eq_ignore_ascii_case(candidate)) {
        score += 100;
    }

    let rem_tokens = split_identifier_tokens(removed);
    let cand_tokens = split_identifier_tokens(candidate);
    if rem_tokens.is_empty() || cand_tokens.is_empty() {
        return score;
    }

    if rem_tokens.len() >= 2 && cand_tokens.len() >= 2 {
        if rem_tokens[0] == cand_tokens[0] {
            score += 25;
        }
        if rem_tokens.last() == cand_tokens.last() {
            score += 25;
        }
    }

    let rem_set: HashSet<&str> = rem_tokens.iter().map(String::as_str).collect();
    let cand_set: HashSet<&str> = cand_tokens.iter().map(String::as_str).collect();
    let shared_tokens = rem_set.intersection(&cand_set).count();
    score += (shared_tokens as i32) * 20;

    let rem_clusters: HashSet<&str> = rem_tokens
        .iter()
        .filter_map(|t| semantic_token_cluster(t))
        .collect();
    let cand_clusters: HashSet<&str> = cand_tokens
        .iter()
        .filter_map(|t| semantic_token_cluster(t))
        .collect();
    let shared_clusters = rem_clusters.intersection(&cand_clusters).count();
    score += ((shared_clusters as i32) * 20).min(35);

    let dice = bigram_dice_similarity(removed, candidate);
    score += (dice * 25.0).round() as i32;

    if let Some(docs) = candidate_docs {
        let docs_lower = docs.to_ascii_lowercase();
        let doc_hits = rem_tokens
            .iter()
            .filter(|t| t.len() >= 4 && !matches!(t.as_str(), "set" | "get" | "action"))
            .filter(|t| docs_lower.contains(t.as_str()))
            .count();
        score += ((doc_hits as i32) * 8).min(24);
    }

    score
}

#[derive(Debug, Clone)]
pub(crate) struct ClassMemberDecl {
    pub(crate) name: String,
    pub(crate) header: String,
    pub(crate) line: usize,
    pub(crate) declaration: String,
    pub(crate) docs_excerpt: Option<String>,
}

pub(crate) fn extract_member_name_from_line(trimmed: &str) -> Option<String> {
    if trimmed.is_empty()
        || trimmed.starts_with('#')
        || trimmed.starts_with("using ")
        || trimmed.starts_with("typedef ")
        || trimmed.starts_with("friend ")
        || trimmed.starts_with("class ")
        || trimmed.starts_with("struct ")
        || trimmed.starts_with("enum ")
        || trimmed.starts_with('~')
    {
        return None;
    }

    if let Some(paren_idx) = trimmed.find('(') {
        let before = trimmed[..paren_idx].trim();
        let tokens = extract_ident_tokens(before);
        let name = tokens.last()?.rsplit("::").next()?.to_string();
        if !name.is_empty()
            && !matches!(name.as_str(), "if" | "for" | "while" | "switch" | "return")
        {
            return Some(name);
        }
        return None;
    }

    if trimmed.ends_with(';') {
        let lhs = trimmed
            .trim_end_matches(';')
            .split('=')
            .next()?
            .split('[')
            .next()?
            .trim();
        let tokens = extract_ident_tokens(lhs);
        if tokens.len() >= 2 {
            let name = tokens.last()?.to_string();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }

    None
}

pub(crate) fn collect_class_members(
    class_chain: &[String],
    headers: &[CachedHeader],
) -> Vec<ClassMemberDecl> {
    let mut members = Vec::new();
    let mut seen_names = HashSet::new();

    for hdr in headers {
        let lines: Vec<&str> = hdr.content.lines().collect();
        let mut current_class: Option<String> = None;
        let mut brace_depth: i32 = 0;
        let mut class_depth: Option<i32> = None;
        let mut is_public = true;

        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('*') {
                continue;
            }

            if let Some((cls_name, _, is_struct)) = parse_class_decl_header(trimmed) {
                current_class = Some(cls_name);
                is_public = is_struct;
                if trimmed.contains('{') {
                    class_depth = Some(brace_depth);
                }
            } else if trimmed == "public:" || trimmed.starts_with("public:") {
                is_public = true;
            } else if trimmed == "private:"
                || trimmed.starts_with("private:")
                || trimmed == "protected:"
                || trimmed.starts_with("protected:")
            {
                is_public = false;
            }

            let open_braces = trimmed.bytes().filter(|&b| b == b'{').count() as i32;
            let close_braces = trimmed.bytes().filter(|&b| b == b'}').count() as i32;

            let in_target_class = current_class
                .as_deref()
                .is_some_and(|cur| class_chain.iter().any(|c| c == cur));

            let inside_class_body = class_depth.is_some_and(|cd| brace_depth == cd + 1);

            if in_target_class && inside_class_body && is_public {
                if let Some(mem_name) = extract_member_name_from_line(trimmed) {
                    if !class_chain.iter().any(|c| c == &mem_name)
                        && seen_names.insert(mem_name.clone())
                    {
                        let (declaration, docs_excerpt) = extract_declaration_and_docs(&lines, idx);
                        members.push(ClassMemberDecl {
                            name: mem_name,
                            header: hdr.rel_path.clone(),
                            line: idx + 1,
                            declaration,
                            docs_excerpt,
                        });
                    }
                }
            }

            brace_depth += open_braces - close_braces;
            if let Some(cd) = class_depth {
                if brace_depth <= cd && close_braces > 0 {
                    current_class = None;
                    class_depth = None;
                    is_public = true;
                }
            }
        }
    }

    members
}

pub(super) fn resolve_removed_symbol_hints(
    report: &DiagnosticReport,
    headers: &[CachedHeader],
    bases_map: &HashMap<String, Vec<String>>,
) -> Vec<SymbolReplacementHint> {
    let queries = extract_missing_member_queries(report);
    if queries.is_empty() {
        return Vec::new();
    }

    let mut hints = Vec::new();
    for query in queries.into_iter().take(MAX_REPLACEMENT_HINTS) {
        let candidates_pool = if let Some(cls) = query.class_name.as_deref() {
            let chain = class_hierarchy_chain(cls, bases_map);
            let mut list = collect_class_members(&chain, headers);
            // Fallback: if class body wasn't parsed, scan headers matching class name
            if list.is_empty() {
                let cls_lower = cls.to_ascii_lowercase();
                let mut seen = HashSet::new();
                for hdr in headers
                    .iter()
                    .filter(|h| h.rel_path.to_ascii_lowercase().contains(&cls_lower))
                {
                    let lines: Vec<&str> = hdr.content.lines().collect();
                    for (idx, line) in lines.iter().enumerate() {
                        let trimmed = line.trim();
                        if trimmed.starts_with("//") || !trimmed.contains('(') {
                            continue;
                        }
                        if let Some(name) = extract_member_name_from_line(trimmed) {
                            if name != cls && seen.insert(name.clone()) {
                                let (declaration, docs_excerpt) =
                                    extract_declaration_and_docs(&lines, idx);
                                list.push(ClassMemberDecl {
                                    name,
                                    header: hdr.rel_path.clone(),
                                    line: idx + 1,
                                    declaration,
                                    docs_excerpt,
                                });
                            }
                        }
                    }
                }
            }
            list
        } else {
            Vec::new()
        };

        let mut scored: Vec<SymbolReplacementCandidate> = candidates_pool
            .into_iter()
            .filter_map(|cand| {
                let score = score_member_similarity(
                    &query.member_name,
                    &cand.name,
                    cand.docs_excerpt.as_deref(),
                    query.compiler_suggestion.as_deref(),
                );
                if score >= 40 {
                    Some(SymbolReplacementCandidate {
                        symbol: cand.name,
                        header: cand.header,
                        line: cand.line,
                        declaration: cand.declaration,
                        docs_excerpt: cand.docs_excerpt,
                        score,
                    })
                } else {
                    None
                }
            })
            .collect();

        scored.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.symbol.cmp(&b.symbol)));
        scored.truncate(MAX_SUGGESTIONS_PER_HINT);

        if !scored.is_empty() {
            hints.push(SymbolReplacementHint {
                class_name: query.class_name,
                removed_symbol: query.member_name,
                suggestions: scored,
            });
        }
    }

    hints
}

pub(super) fn collect_available_member_summaries(
    report: &DiagnosticReport,
    headers: &[CachedHeader],
    bases_map: &HashMap<String, Vec<String>>,
    matched_hints: &[SymbolReplacementHint],
) -> Vec<String> {
    let queries = extract_missing_member_queries(report);
    let mut out = Vec::new();
    let mut seen_classes = HashSet::new();
    let preferred_verbs = [
        "begin",
        "read",
        "write",
        "writeByte",
        "writeUChar",
        "put",
        "get",
        "commit",
        "end",
    ];

    for query in queries {
        let Some(cls) = query.class_name.as_deref() else {
            continue;
        };
        if matched_hints
            .iter()
            .any(|h| h.removed_symbol == query.member_name && h.class_name.as_deref() == Some(cls))
        {
            continue;
        }
        if !seen_classes.insert(cls.to_string()) {
            continue;
        }
        let chain = class_hierarchy_chain(cls, bases_map);
        let mut members = collect_class_members(&chain, headers);
        if members.is_empty() {
            continue;
        }
        members.sort_by_key(|m| {
            let pref = preferred_verbs
                .iter()
                .position(|v| *v == m.name)
                .unwrap_or(preferred_verbs.len());
            (pref, m.line)
        });
        let sample: Vec<String> = members
            .into_iter()
            .take(10)
            .map(|m| m.declaration)
            .collect();
        let header_hint = headers
            .iter()
            .find(|h| !h.lib_name.is_empty() && h.content.contains(cls))
            .map(|h| {
                if h.lib_version.is_empty() {
                    format!("{} ({})", h.lib_name, h.rel_path)
                } else {
                    format!("{} {} ({})", h.lib_name, h.lib_version, h.rel_path)
                }
            })
            .unwrap_or_else(|| "resolved header".to_string());
        out.push(format!(
            "- `{}` in {} has NO `{}`. Actual public members:\n```cpp\n{}\n```",
            cls,
            header_hint,
            query.member_name,
            sample.join("\n")
        ));
    }

    out
}
