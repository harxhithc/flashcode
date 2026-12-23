use super::diagnostics_query::contains_ident;
use super::headers::is_example_source_file;
use super::types::{
    DependentTypeDef, ExampleSnippet, InstalledLib, ResolvedInclude, ResolvedSymbol,
    SymbolReplacementHint, MAX_EXAMPLE_SCAN_FILES, MAX_EXAMPLE_SNIPPETS,
};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn collect_example_files(lib_root: &Path) -> Vec<(PathBuf, String)> {
    let examples_dir = lib_root.join("examples");
    if !examples_dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut stack = vec![examples_dir];
    while let Some(dir) = stack.pop() {
        if out.len() >= MAX_EXAMPLE_SCAN_FILES {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() && is_example_source_file(&p) {
                let rel = p
                    .strip_prefix(lib_root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((p, rel));
                if out.len() >= MAX_EXAMPLE_SCAN_FILES {
                    break;
                }
            }
        }
    }
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

fn score_text_terms(
    text: &str,
    high_signal_terms: &[String],
    secondary_terms: &[String],
    mut matched: Option<&mut Vec<String>>,
) -> usize {
    let mut score = 0usize;
    for (terms, weight) in [(high_signal_terms, 15usize), (secondary_terms, 4usize)] {
        for term in terms {
            if contains_ident(text, term) {
                score += weight;
                if let Some(out) = matched.as_mut() {
                    out.push(term.clone());
                }
            }
        }
    }
    score
}

pub(super) fn extract_example_snippets(
    includes: &[ResolvedInclude],
    libs: &[InstalledLib],
    symbols: &[ResolvedSymbol],
    dependent_types: &[DependentTypeDef],
    replacement_hints: &[SymbolReplacementHint],
) -> Vec<ExampleSnippet> {
    // High-signal target terms (dependent types, replacement suggestions, and symbol methods/classes)
    let mut high_signal_terms: Vec<String> = Vec::new();
    let mut secondary_terms: Vec<String> = Vec::new();
    let mut seen = HashSet::new();

    for dt in dependent_types {
        if seen.insert(dt.name.clone()) {
            high_signal_terms.push(dt.name.clone());
        }
    }
    for hint in replacement_hints {
        if let Some(top) = hint.suggestions.first() {
            if seen.insert(top.symbol.clone()) {
                high_signal_terms.push(top.symbol.clone());
            }
        }
    }
    for sym in symbols {
        if let Some((cls, mem)) = sym.symbol.split_once("::") {
            if seen.insert(cls.to_string()) {
                secondary_terms.push(cls.to_string());
            }
            if seen.insert(mem.to_string()) {
                secondary_terms.push(mem.to_string());
            }
        } else if seen.insert(sym.symbol.clone()) {
            secondary_terms.push(sym.symbol.clone());
        }
    }

    if high_signal_terms.is_empty() && secondary_terms.is_empty() {
        return Vec::new();
    }

    // Target libraries resolved via #include or symbol hits
    let mut target_lib_dirs: Vec<&InstalledLib> = Vec::new();
    let mut seen_dirs = HashSet::new();
    for inc in includes {
        if let Some(dir) = &inc.install_dir {
            if seen_dirs.insert(dir.clone()) {
                if let Some(lib) = libs.iter().find(|l| l.path.to_string_lossy() == *dir) {
                    target_lib_dirs.push(lib);
                }
            }
        }
    }
    for sym in symbols {
        if let Some(lib_name) = &sym.library {
            if let Some(lib) = libs.iter().find(|l| l.name == *lib_name) {
                let dir_s = lib.path.to_string_lossy().to_string();
                if seen_dirs.insert(dir_s) {
                    target_lib_dirs.push(lib);
                }
            }
        }
    }

    struct ScoredExample {
        score: usize,
        snippet: ExampleSnippet,
    }
    let mut candidates: Vec<ScoredExample> = Vec::new();

    for lib in target_lib_dirs {
        for (abs_path, rel_path) in collect_example_files(&lib.path) {
            let Ok(content) = fs::read_to_string(&abs_path) else {
                continue;
            };
            let mut matched = Vec::new();
            let mut file_score = score_text_terms(
                &content,
                &high_signal_terms,
                &secondary_terms,
                Some(&mut matched),
            );

            if file_score == 0 || (high_signal_terms.is_empty() && matched.len() < 2) {
                continue;
            }
            if !high_signal_terms.is_empty()
                && !matched.iter().any(|m| high_signal_terms.contains(m))
            {
                // Still allow if no high-signal term matched anywhere else, with lower priority
                file_score = file_score.min(8);
            }

            let lines: Vec<&str> = content.lines().collect();
            if lines.is_empty() {
                continue;
            }

            // Pick the 12-line window with highest match density
            let window = 12usize.min(lines.len());
            let mut best_start = 0usize;
            let mut best_win_score = 0usize;
            for start in 0..=lines.len().saturating_sub(window) {
                let joined = lines[start..start + window].join("\n");
                let wscore = score_text_terms(&joined, &high_signal_terms, &secondary_terms, None);
                if wscore > best_win_score {
                    best_win_score = wscore;
                    best_start = start;
                }
            }

            let mut end = (best_start + window).min(lines.len());
            while best_start < end && lines[best_start].trim().is_empty() {
                best_start += 1;
            }
            while end > best_start && lines[end - 1].trim().is_empty() {
                end -= 1;
            }
            if best_start >= end {
                continue;
            }

            let snippet_text = lines[best_start..end].join("\n");
            candidates.push(ScoredExample {
                score: file_score * 10 + best_win_score,
                snippet: ExampleSnippet {
                    library: lib.name.clone(),
                    file: rel_path,
                    start_line: best_start + 1,
                    end_line: end,
                    matched_symbols: matched,
                    snippet: snippet_text,
                },
            });
        }
    }

    candidates.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.snippet.file.cmp(&b.snippet.file))
    });
    candidates
        .into_iter()
        .take(MAX_EXAMPLE_SNIPPETS)
        .map(|c| c.snippet)
        .collect()
}
