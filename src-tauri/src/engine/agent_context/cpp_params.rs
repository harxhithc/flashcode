use super::types::DependentTypeField;
use std::collections::HashSet;

fn is_builtin_cpp_type(name: &str) -> bool {
    let bare = name.rsplit("::").next().unwrap_or(name);
    matches!(
        bare,
        "void"
            | "bool"
            | "char"
            | "wchar_t"
            | "char8_t"
            | "char16_t"
            | "char32_t"
            | "short"
            | "int"
            | "long"
            | "float"
            | "double"
            | "size_t"
            | "ssize_t"
            | "ptrdiff_t"
            | "int8_t"
            | "uint8_t"
            | "int16_t"
            | "uint16_t"
            | "int32_t"
            | "uint32_t"
            | "int64_t"
            | "uint64_t"
            | "intptr_t"
            | "uintptr_t"
            | "String"
            | "Print"
            | "Stream"
            | "auto"
            | "nullptr_t"
    )
}

fn split_top_level_params(param_list: &str) -> Vec<&str> {
    let mut params = Vec::new();
    let mut start = 0usize;
    let mut paren = 0i32;
    let mut angle = 0i32;
    let mut bracket = 0i32;

    for (idx, ch) in param_list.char_indices() {
        match ch {
            '(' => paren += 1,
            ')' => paren = (paren - 1).max(0),
            '<' => angle += 1,
            '>' => angle = (angle - 1).max(0),
            '[' => bracket += 1,
            ']' => bracket = (bracket - 1).max(0),
            ',' if paren == 0 && angle == 0 && bracket == 0 => {
                params.push(&param_list[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start <= param_list.len() {
        params.push(&param_list[start..]);
    }
    params
}

pub(super) fn extract_ident_tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_alphanumeric() || c == '_' {
            cur.push(c);
        } else if c == ':' && i + 1 < chars.len() && chars[i + 1] == ':' && !cur.is_empty() {
            cur.push_str("::");
            i += 1;
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
        i += 1;
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

pub fn extract_parameter_type_names(declaration: &str) -> Vec<String> {
    let Some(open_idx) = declaration.find('(') else {
        return Vec::new();
    };
    let mut depth = 0i32;
    let mut close_idx = None;
    for (offset, ch) in declaration[open_idx..].char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    close_idx = Some(open_idx + offset);
                    break;
                }
            }
            _ => {}
        }
    }
    let Some(end_idx) = close_idx else {
        return Vec::new();
    };
    let inner = declaration[open_idx + 1..end_idx].trim();
    if inner.is_empty() || inner == "void" {
        return Vec::new();
    }

    let mut types = Vec::new();
    let mut seen = HashSet::new();

    for raw_param in split_top_level_params(inner) {
        let param = raw_param.trim();
        if param.is_empty() || param == "..." || param.contains("(*") || param.contains("::*") {
            continue;
        }

        // Strip default value `= ...`
        let before_default = param.split('=').next().unwrap_or(param).trim();

        // Check template arguments inside `<...>` first
        if let (Some(lt), Some(gt)) = (before_default.find('<'), before_default.rfind('>')) {
            if lt < gt {
                for tok in extract_ident_tokens(&before_default[lt + 1..gt]) {
                    let bare = tok.rsplit("::").next().unwrap_or(&tok).to_string();
                    if !is_builtin_cpp_type(&bare) && seen.insert(bare.clone()) {
                        types.push(bare);
                    }
                }
            }
        }

        // Strip `[...]` array suffixes and `<...>` template clause from main type parsing
        let mut cleaned = String::with_capacity(before_default.len());
        let mut ang = 0i32;
        let mut brk = 0i32;
        for ch in before_default.chars() {
            match ch {
                '<' => ang += 1,
                '>' => ang = (ang - 1).max(0),
                '[' => brk += 1,
                ']' => brk = (brk - 1).max(0),
                _ if ang == 0 && brk == 0 => cleaned.push(ch),
                _ => {}
            }
        }

        let tokens: Vec<String> = extract_ident_tokens(&cleaned)
            .into_iter()
            .filter(|t| {
                !matches!(
                    t.as_str(),
                    "const"
                        | "volatile"
                        | "constexpr"
                        | "mutable"
                        | "restrict"
                        | "struct"
                        | "class"
                        | "enum"
                        | "union"
                        | "typename"
                        | "unsigned"
                        | "signed"
                        | "long"
                        | "short"
                        | "register"
                        | "static"
                )
            })
            .collect();

        let type_tok = if tokens.len() >= 2 {
            // Last token is parameter name when there are >= 2 tokens
            Some(tokens[tokens.len() - 2].as_str())
        } else if tokens.len() == 1 {
            Some(tokens[0].as_str())
        } else {
            None
        };

        if let Some(tok) = type_tok {
            let bare = tok.rsplit("::").next().unwrap_or(tok).to_string();
            if !bare.is_empty() && !is_builtin_cpp_type(&bare) && seen.insert(bare.clone()) {
                types.push(bare);
            }
        }
    }

    types
}

pub(super) fn strip_inline_comment(line: &str) -> &str {
    let mut in_str = false;
    let mut prev = '\0';
    let bytes = line.as_bytes();
    for i in 0..bytes.len() {
        let c = bytes[i] as char;
        if c == '"' && prev != '\\' {
            in_str = !in_str;
        } else if !in_str && c == '/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            return &line[..i];
        }
        prev = c;
    }
    line
}

pub(super) fn parse_struct_fields(def_lines: &[&str]) -> Vec<DependentTypeField> {
    let mut fields = Vec::new();
    let mut brace_depth = 0i32;

    for raw in def_lines {
        let no_comment = strip_inline_comment(raw).trim();
        let open = no_comment.bytes().filter(|&b| b == b'{').count() as i32;
        let close = no_comment.bytes().filter(|&b| b == b'}').count() as i32;

        if brace_depth == 1
            && !no_comment.is_empty()
            && !no_comment.starts_with("public:")
            && !no_comment.starts_with("private:")
            && !no_comment.starts_with("protected:")
            && !no_comment.starts_with("typedef ")
            && !no_comment.starts_with("using ")
            && !no_comment.starts_with("friend ")
            && !no_comment.starts_with('#')
            && no_comment.ends_with(';')
        {
            let stmt = no_comment.trim_end_matches(';').trim();
            // Skip method prototypes (e.g. `void foo(int x);`), but allow default constructors only if no `(` before `=`
            let lhs = stmt.split('=').next().unwrap_or(stmt).trim();
            let rhs = stmt.split_once('=').map(|(_, v)| v.trim().to_string());
            if !lhs.contains('(') {
                let lhs_clean = lhs.split('[').next().unwrap_or(lhs).trim();
                if let Some(last_ws) =
                    lhs_clean.rfind(|c: char| c.is_whitespace() || c == '*' || c == '&')
                {
                    let field_name = lhs_clean[last_ws + 1..].trim();
                    let field_type = lhs_clean[..=last_ws].trim();
                    if !field_name.is_empty()
                        && !field_type.is_empty()
                        && field_name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_')
                    {
                        fields.push(DependentTypeField {
                            name: field_name.to_string(),
                            field_type: field_type.to_string(),
                            default_value: rhs,
                        });
                    }
                }
            }
        }

        brace_depth += open - close;
    }

    fields
}
