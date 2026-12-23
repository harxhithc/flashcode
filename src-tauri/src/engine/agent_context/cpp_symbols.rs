use super::diagnostics_query::{
    clean_cpp_class_name, contains_ident, extract_declaration_and_docs,
};
use super::types::{CachedHeader, ResolvedInclude, ResolvedSymbol, MAX_RESOLVED_SYMBOLS};
use std::collections::{HashMap, HashSet, VecDeque};

pub(crate) fn parse_class_decl_header(line: &str) -> Option<(String, Vec<String>, bool)> {
    let trimmed = line.trim();
    let rest = trimmed
        .strip_prefix("class ")
        .or_else(|| trimmed.strip_prefix("struct "))?
        .trim();

    // Ignore forward declarations like `class SX1278;`
    if rest.ends_with(';') && !rest.contains('{') {
        return None;
    }

    let name: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if name.is_empty() {
        return None;
    }

    let is_struct = trimmed.starts_with("struct ");
    let mut bases = Vec::new();
    let after_name = rest[name.len()..].trim();
    if let Some(after_colon) = after_name.strip_prefix(':') {
        let base_list = after_colon.split('{').next().unwrap_or(after_colon);
        for part in base_list.split(',') {
            let mut tokens = part.split_whitespace();
            let mut candidate: Option<&str> = None;
            for tok in &mut tokens {
                if matches!(tok, "public" | "protected" | "private" | "virtual") {
                    continue;
                }
                candidate = Some(tok);
                break;
            }
            if let Some(raw_base) = candidate {
                let cleaned = clean_cpp_class_name(raw_base);
                if !cleaned.is_empty() {
                    bases.push(cleaned);
                }
            }
        }
    }

    Some((name, bases, is_struct))
}

pub(crate) fn build_class_bases_map(headers: &[CachedHeader]) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for hdr in headers {
        let lines: Vec<&str> = hdr.content.lines().collect();
        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if !(trimmed.starts_with("class ") || trimmed.starts_with("struct ")) {
                continue;
            }
            // Join up to 2 continuation lines if `{` or `:` spans multiple lines
            let mut combined = trimmed.to_string();
            if !trimmed.contains('{') && !trimmed.contains(';') {
                for next in lines.iter().skip(idx + 1).take(2) {
                    combined.push(' ');
                    combined.push_str(next.trim());
                    if next.contains('{') || next.contains(';') {
                        break;
                    }
                }
            }
            if let Some((name, bases, _)) = parse_class_decl_header(&combined) {
                if !bases.is_empty() {
                    map.entry(name).or_default().extend(bases);
                }
            }
        }
    }
    map
}

pub(crate) fn class_hierarchy_chain(
    class_name: &str,
    bases_map: &HashMap<String, Vec<String>>,
) -> Vec<String> {
    let mut chain = Vec::new();
    let mut visited = HashSet::new();
    let mut queue = VecDeque::new();
    queue.push_back(class_name.to_string());

    while let Some(cur) = queue.pop_front() {
        if !visited.insert(cur.clone()) {
            continue;
        }
        chain.push(cur.clone());
        if chain.len() >= 8 {
            break;
        }
        if let Some(bases) = bases_map.get(&cur) {
            for b in bases {
                if !visited.contains(b) {
                    queue.push_back(b.clone());
                }
            }
        }
    }
    chain
}

pub(super) fn resolve_symbols_in_libs(
    queries: &[String],
    includes: &[ResolvedInclude],
    headers: &[CachedHeader],
    bases_map: &HashMap<String, Vec<String>>,
) -> Vec<ResolvedSymbol> {
    if queries.is_empty() {
        return Vec::new();
    }

    let included_dirs: HashSet<String> = includes
        .iter()
        .filter_map(|i| i.install_dir.clone())
        .collect();

    let mut results = Vec::new();
    let mut seen_locs = HashSet::new();

    for query in queries {
        if results.len() >= MAX_RESOLVED_SYMBOLS {
            break;
        }
        let (class_hint, member_name) = if let Some((cls, mem)) = query.split_once("::") {
            (Some(clean_cpp_class_name(cls)), mem.trim())
        } else {
            (None, query.as_str())
        };

        let class_chain: Vec<String> = class_hint
            .as_deref()
            .map(|cls| class_hierarchy_chain(cls, bases_map))
            .unwrap_or_default();

        // Order headers: included libraries first, then class/base filename match
        let mut ordered_headers: Vec<&CachedHeader> = headers.iter().collect();
        ordered_headers.sort_by_key(|h| {
            let lib_rank = if !h.lib_dir.is_empty() && included_dirs.contains(&h.lib_dir) {
                0
            } else if !h.lib_dir.is_empty() {
                1
            } else {
                2
            };
            let rel_lower = h.rel_path.to_ascii_lowercase();
            let cls_rank = class_chain
                .iter()
                .position(|c| rel_lower.contains(&c.to_ascii_lowercase()))
                .unwrap_or(99);
            (lib_rank, cls_rank, h.rel_path.len())
        });

        let mut hits_for_query = 0usize;
        for hdr in ordered_headers {
            if results.len() >= MAX_RESOLVED_SYMBOLS || hits_for_query >= 2 {
                break;
            }
            let lines: Vec<&str> = hdr.content.lines().collect();
            let mut current_class: Option<String> = None;
            let mut brace_depth: i32 = 0;
            let mut class_depth: Option<i32> = None;

            for (idx, line) in lines.iter().enumerate() {
                let trimmed = line.trim();
                if trimmed.starts_with("//")
                    || trimmed.starts_with("/*")
                    || trimmed.starts_with('*')
                {
                    continue;
                }

                if let Some((cls_name, _, _)) = parse_class_decl_header(trimmed) {
                    current_class = Some(cls_name);
                    if trimmed.contains('{') {
                        class_depth = Some(brace_depth);
                    }
                }

                let open_braces = trimmed.bytes().filter(|&b| b == b'{').count() as i32;
                let close_braces = trimmed.bytes().filter(|&b| b == b'}').count() as i32;

                if contains_ident(trimmed, member_name) {
                    let looks_like_decl = trimmed.contains('(')
                        || trimmed.starts_with("class ")
                        || trimmed.starts_with("struct ")
                        || trimmed.starts_with("#define ");

                    let class_matches = match class_hint.as_deref() {
                        Some(cls) => {
                            let chain_match = current_class
                                .as_deref()
                                .is_some_and(|cur| class_chain.iter().any(|c| c == cur));
                            let file_match = hdr
                                .rel_path
                                .to_ascii_lowercase()
                                .contains(&cls.to_ascii_lowercase());
                            let qualified_match = trimmed.contains(&format!("{}::", cls));
                            chain_match || file_match || qualified_match
                        }
                        None => true,
                    };

                    if looks_like_decl && class_matches {
                        let loc_key = (hdr.abs_path.to_string_lossy().to_string(), idx + 1);
                        if seen_locs.insert(loc_key.clone()) {
                            let (declaration, docs_excerpt) =
                                extract_declaration_and_docs(&lines, idx);
                            results.push(ResolvedSymbol {
                                symbol: query.clone(),
                                library: (!hdr.lib_name.is_empty()).then(|| hdr.lib_name.clone()),
                                version: (!hdr.lib_version.is_empty())
                                    .then(|| hdr.lib_version.clone()),
                                header: hdr.rel_path.clone(),
                                abs_path: loc_key.0,
                                line: idx + 1,
                                declaration,
                                docs_excerpt,
                            });
                            hits_for_query += 1;
                            if hits_for_query >= 2 || results.len() >= MAX_RESOLVED_SYMBOLS {
                                break;
                            }
                        }
                    }
                }

                brace_depth += open_braces - close_braces;
                if let Some(cd) = class_depth {
                    if brace_depth <= cd && close_braces > 0 {
                        current_class = None;
                        class_depth = None;
                    }
                }
            }
        }
    }

    results
}
