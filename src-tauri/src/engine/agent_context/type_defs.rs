use super::cpp_params::{
    extract_ident_tokens, extract_parameter_type_names, parse_struct_fields, strip_inline_comment,
};
use super::diagnostics_query::{contains_ident, is_ident_char};
use super::types::{
    CachedHeader, DependentTypeDef, MacroDefinitionHint, ResolvedSymbol, MAX_CONTEXT_DIAGNOSTICS,
    MAX_DEPENDENT_TYPES, MAX_MACROS_PER_DEPENDENT_TYPE, MAX_MACRO_VALUE_CHARS, MAX_TYPE_DEF_LINES,
};
use crate::engine::diagnostics::DiagnosticReport;
use std::collections::HashSet;

pub(crate) fn find_type_definition_in_header(
    hdr: &CachedHeader,
    type_name: &str,
) -> Option<DependentTypeDef> {
    let lines: Vec<&str> = hdr.content.lines().collect();

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('*') {
            continue;
        }
        if !contains_ident(trimmed, type_name) {
            continue;
        }

        // Case 1: `using TypeName = ...;`
        if let Some(after_using) = trimmed.strip_prefix("using ") {
            let after_using = after_using.trim();
            if after_using.starts_with(type_name)
                && after_using[type_name.len()..].trim_start().starts_with('=')
            {
                let mut block = Vec::new();
                for l in lines.iter().skip(idx).take(8) {
                    block.push(l.trim_end());
                    if l.contains(';') {
                        break;
                    }
                }
                return Some(DependentTypeDef {
                    name: type_name.to_string(),
                    library: (!hdr.lib_name.is_empty()).then(|| hdr.lib_name.clone()),
                    header: hdr.rel_path.clone(),
                    line: idx + 1,
                    definition: block.join("\n"),
                    fields: Vec::new(),
                    macro_definitions: Vec::new(),
                });
            }
        }

        // Case 2: `struct TypeName ... {` / `class TypeName ... {` / `enum [class] TypeName ... {`
        let decl_prefix_match = [
            "struct ",
            "class ",
            "enum class ",
            "enum struct ",
            "enum ",
            "typedef struct ",
            "typedef enum ",
        ]
        .iter()
        .find_map(|prefix| {
            trimmed
                .strip_prefix(prefix)
                .map(|rest| (*prefix, rest.trim()))
        });

        if let Some((prefix, rest)) = decl_prefix_match {
            let starts_with_type = rest.starts_with(type_name)
                && rest[type_name.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| !is_ident_char(c as u8));

            if starts_with_type {
                // Verify it's not a forward declaration (`struct Foo;`)
                let mut has_brace = trimmed.contains('{');
                if !has_brace && !trimmed.contains(';') {
                    for next in lines.iter().skip(idx + 1).take(3) {
                        if next.contains('{') {
                            has_brace = true;
                            break;
                        }
                        if next.contains(';') {
                            break;
                        }
                    }
                }
                if has_brace {
                    let mut collected = Vec::new();
                    let mut depth = 0i32;
                    let mut entered = false;
                    for l in lines.iter().skip(idx).take(MAX_TYPE_DEF_LINES) {
                        collected.push(*l);
                        let nc = strip_inline_comment(l);
                        let open = nc.bytes().filter(|&b| b == b'{').count() as i32;
                        let close = nc.bytes().filter(|&b| b == b'}').count() as i32;
                        if open > 0 {
                            entered = true;
                        }
                        depth += open - close;
                        if entered && depth <= 0 {
                            break;
                        }
                    }
                    let fields = if prefix.contains("enum") {
                        Vec::new()
                    } else {
                        parse_struct_fields(&collected)
                    };
                    return Some(DependentTypeDef {
                        name: type_name.to_string(),
                        library: (!hdr.lib_name.is_empty()).then(|| hdr.lib_name.clone()),
                        header: hdr.rel_path.clone(),
                        line: idx + 1,
                        definition: collected.join("\n"),
                        fields,
                        macro_definitions: Vec::new(),
                    });
                }
            }
        }

        // Case 3: `typedef struct { ... } TypeName;` (closing line has `} TypeName;`)
        if trimmed.starts_with('}') && trimmed.contains(';') {
            let after_brace = trimmed.trim_start_matches('}').trim();
            let alias = after_brace.trim_end_matches(';').trim();
            if alias == type_name {
                // Walk backwards to find matching `typedef struct` or `typedef enum`
                let mut depth = 0i32;
                let mut start_idx = idx;
                for back in (0..=idx).rev().take(MAX_TYPE_DEF_LINES) {
                    let nc = strip_inline_comment(lines[back]);
                    let open = nc.bytes().filter(|&b| b == b'{').count() as i32;
                    let close = nc.bytes().filter(|&b| b == b'}').count() as i32;
                    depth += close - open;
                    if depth <= 0
                        && (lines[back].trim().starts_with("typedef ")
                            || lines[back].trim().starts_with("struct ")
                            || lines[back].trim().starts_with("enum "))
                    {
                        start_idx = back;
                        break;
                    }
                }
                if start_idx < idx {
                    let slice = &lines[start_idx..=idx];
                    let is_enum = slice[0].trim().contains("enum");
                    let fields = if is_enum {
                        Vec::new()
                    } else {
                        parse_struct_fields(slice)
                    };
                    return Some(DependentTypeDef {
                        name: type_name.to_string(),
                        library: (!hdr.lib_name.is_empty()).then(|| hdr.lib_name.clone()),
                        header: hdr.rel_path.clone(),
                        line: start_idx + 1,
                        definition: slice.join("\n"),
                        fields,
                        macro_definitions: Vec::new(),
                    });
                }
            }
        }
    }

    None
}

fn is_macro_candidate_ident(tok: &str) -> bool {
    let mut chars = tok.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    if matches!(
        tok,
        "true" | "false" | "nullptr" | "NULL" | "sizeof" | "alignof" | "const" | "static"
    ) {
        return false;
    }
    tok.len() >= 2
}

fn parse_object_macro_define(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    let after_hash = trimmed.strip_prefix('#')?.trim_start();
    let after_define = after_hash.strip_prefix("define")?;
    if !after_define.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    let rest = after_define.trim_start();
    let name: String = rest
        .chars()
        .take_while(|c| is_ident_char(*c as u8))
        .collect();
    if name.is_empty() {
        return None;
    }
    let after_name = &rest[name.len()..];
    // Skip function-like macros (`#define FOO(x) ...`) and empty header guards (`#define FOO_H`)
    if after_name.starts_with('(') || !after_name.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    let raw_val = strip_inline_comment(after_name).trim();
    let val = raw_val.split("/*").next().unwrap_or(raw_val).trim();
    if val.is_empty() {
        return None;
    }
    let clipped: String = val.chars().take(MAX_MACRO_VALUE_CHARS).collect();
    Some((name, clipped))
}

fn collect_macro_definitions_by_name(
    names: &HashSet<String>,
    preferred_lib: Option<&str>,
    preferred_header: &str,
    headers: &[CachedHeader],
) -> Vec<MacroDefinitionHint> {
    if names.is_empty() {
        return Vec::new();
    }
    let mut ordered: Vec<&CachedHeader> = headers.iter().collect();
    ordered.sort_by_key(|h| {
        let same_lib = preferred_lib.is_some_and(|l| !l.is_empty() && h.lib_name == l);
        let same_hdr = h.rel_path == preferred_header;
        (
            if same_lib && same_hdr {
                0
            } else if same_lib {
                1
            } else {
                2
            },
            h.rel_path.len(),
        )
    });

    let mut found = Vec::new();
    let mut seen_names = HashSet::new();
    for hdr in ordered {
        for (idx, line) in hdr.content.lines().enumerate() {
            let Some((name, value)) = parse_object_macro_define(line) else {
                continue;
            };
            if names.contains(&name) && seen_names.insert(name.clone()) {
                found.push(MacroDefinitionHint {
                    name,
                    value,
                    header: hdr.rel_path.clone(),
                    line: idx + 1,
                });
                if found.len() >= MAX_MACROS_PER_DEPENDENT_TYPE {
                    return found;
                }
            }
        }
    }
    found
}

pub(crate) fn populate_dependent_type_macros(dt: &mut DependentTypeDef, headers: &[CachedHeader]) {
    let field_names: HashSet<&str> = dt.fields.iter().map(|f| f.name.as_str()).collect();
    let mut target_macros = HashSet::new();
    for field in &dt.fields {
        let Some(default_val) = field.default_value.as_deref() else {
            continue;
        };
        for tok in extract_ident_tokens(default_val) {
            let bare = tok.rsplit("::").next().unwrap_or(&tok);
            if bare != dt.name && !field_names.contains(bare) && is_macro_candidate_ident(bare) {
                target_macros.insert(bare.to_string());
            }
        }
    }

    if target_macros.is_empty() {
        return;
    }

    let mut defs = collect_macro_definitions_by_name(
        &target_macros,
        dt.library.as_deref(),
        &dt.header,
        headers,
    );

    // 1-hop transitive macro lookup (e.g. DEFAULT_FREQ -> RADIOLIB_UNIT_MEGA)
    if defs.len() < MAX_MACROS_PER_DEPENDENT_TYPE {
        let mut hop_targets = HashSet::new();
        let already_found: HashSet<String> = defs.iter().map(|d| d.name.clone()).collect();
        for def in &defs {
            for tok in extract_ident_tokens(&def.value) {
                let bare = tok.rsplit("::").next().unwrap_or(&tok);
                if !already_found.contains(bare) && is_macro_candidate_ident(bare) {
                    hop_targets.insert(bare.to_string());
                }
            }
        }
        if !hop_targets.is_empty() {
            let extra = collect_macro_definitions_by_name(
                &hop_targets,
                dt.library.as_deref(),
                &dt.header,
                headers,
            );
            for item in extra {
                if defs.len() >= MAX_MACROS_PER_DEPENDENT_TYPE {
                    break;
                }
                if !defs.iter().any(|d| d.name == item.name) {
                    defs.push(item);
                }
            }
        }
    }

    dt.macro_definitions = defs;
}

pub(crate) fn resolve_dependent_types_for_decls(
    decls: &[(&str, Option<&str>)],
    headers: &[CachedHeader],
    max_types: usize,
) -> Vec<DependentTypeDef> {
    let mut candidate_types: Vec<(String, Option<String>)> = Vec::new();
    let mut seen_types = HashSet::new();

    for &(decl, lib_opt) in decls {
        for t in extract_parameter_type_names(decl) {
            if seen_types.insert(t.clone()) {
                candidate_types.push((t, lib_opt.map(ToString::to_string)));
            }
        }
    }

    let mut resolved = Vec::new();
    for (type_name, preferred_lib) in candidate_types {
        if resolved.len() >= max_types {
            break;
        }
        let mut ordered: Vec<&CachedHeader> = headers.iter().collect();
        ordered.sort_by_key(|h| {
            let same_lib = preferred_lib
                .as_deref()
                .is_some_and(|l| !l.is_empty() && h.lib_name == l);
            (if same_lib { 0 } else { 1 }, h.rel_path.len())
        });

        for hdr in ordered {
            if let Some(mut def) = find_type_definition_in_header(hdr, &type_name) {
                populate_dependent_type_macros(&mut def, headers);
                resolved.push(def);
                break;
            }
        }
    }

    resolved
}

pub(super) fn resolve_dependent_types(
    symbols: &[ResolvedSymbol],
    report: &DiagnosticReport,
    headers: &[CachedHeader],
) -> Vec<DependentTypeDef> {
    let mut owned_decls: Vec<(String, Option<String>)> = symbols
        .iter()
        .map(|s| (s.declaration.clone(), s.library.clone()))
        .collect();

    // Also inspect compiler `note: candidate:` lines in case a signature wasn't directly resolved
    for diag in report.diagnostics.iter().take(MAX_CONTEXT_DIAGNOSTICS) {
        for note in &diag.notes {
            if let Some(cand_idx) = note.find("candidate:") {
                let sig = note[cand_idx + "candidate:".len()..]
                    .trim()
                    .trim_matches('\'');
                owned_decls.push((sig.to_string(), None));
            }
        }
    }

    let borrowed: Vec<(&str, Option<&str>)> = owned_decls
        .iter()
        .map(|(d, l)| (d.as_str(), l.as_deref()))
        .collect();
    resolve_dependent_types_for_decls(&borrowed, headers, MAX_DEPENDENT_TYPES)
}
