use super::types::{
    DependentTypeDef, ExampleSnippet, FailingSourceRange, InstalledLib, ResolvedInclude,
    ResolvedSymbol, SymbolReplacementHint,
};
use crate::engine::diagnostics::{CompilerDiagnostic, DiagnosticContextLine, UsedLibraryInfo};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

pub(super) fn consolidate_source_ranges(
    diagnostics: &[CompilerDiagnostic],
) -> Vec<FailingSourceRange> {
    let mut by_file: BTreeMap<String, Vec<&DiagnosticContextLine>> = BTreeMap::new();
    for diag in diagnostics {
        if diag.file.is_empty() || diag.context_lines.is_empty() {
            continue;
        }
        by_file
            .entry(diag.file.clone())
            .or_default()
            .extend(diag.context_lines.iter());
    }

    let mut ranges = Vec::new();
    for (file, raw_lines) in by_file {
        let mut line_map: BTreeMap<usize, DiagnosticContextLine> = BTreeMap::new();
        for cl in raw_lines {
            line_map
                .entry(cl.line)
                .and_modify(|existing| {
                    existing.is_target = existing.is_target || cl.is_target;
                })
                .or_insert_with(|| cl.clone());
        }

        let sorted: Vec<DiagnosticContextLine> = line_map.into_values().collect();
        if sorted.is_empty() {
            continue;
        }

        let mut cur_group: Vec<DiagnosticContextLine> = vec![sorted[0].clone()];
        for cl in sorted.into_iter().skip(1) {
            let prev_line = cur_group.last().map(|l| l.line).unwrap_or(0);
            if cl.line <= prev_line + 2 {
                cur_group.push(cl);
            } else {
                let start_line = cur_group.first().map(|l| l.line).unwrap_or(1);
                let end_line = cur_group.last().map(|l| l.line).unwrap_or(start_line);
                ranges.push(FailingSourceRange {
                    file: file.clone(),
                    start_line,
                    end_line,
                    lines: std::mem::take(&mut cur_group),
                });
                cur_group.push(cl);
            }
        }
        if !cur_group.is_empty() {
            let start_line = cur_group.first().map(|l| l.line).unwrap_or(1);
            let end_line = cur_group.last().map(|l| l.line).unwrap_or(start_line);
            ranges.push(FailingSourceRange {
                file,
                start_line,
                end_line,
                lines: cur_group,
            });
        }
    }

    ranges
}

pub(super) fn is_external_library_diag(
    diag: &CompilerDiagnostic,
    sketch_dir: Option<&Path>,
) -> bool {
    let Some(sketch_root) = sketch_dir else {
        return false;
    };
    if diag.file.is_empty() || diag.file == "linker" || diag.file == "compiler" {
        return false;
    }
    let Some(abs) = diag.abs_path.as_deref().filter(|s| !s.trim().is_empty()) else {
        return false;
    };
    let diag_path = Path::new(abs);
    let sketch_canon = fs::canonicalize(sketch_root).unwrap_or_else(|_| sketch_root.to_path_buf());
    let diag_canon = fs::canonicalize(diag_path).unwrap_or_else(|_| diag_path.to_path_buf());
    !diag_canon.starts_with(&sketch_canon) && !diag_canon.starts_with(sketch_root)
}

pub(super) fn render_diagnostics_section(
    diagnostics: &[CompilerDiagnostic],
    board_fqbn: Option<&str>,
    sketch_dir: Option<&Path>,
    board_mismatch_notice: Option<&str>,
) -> String {
    let mut out = String::new();
    if let Some(fqbn) = board_fqbn.filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("Target Board FQBN: `{}`\n", fqbn.trim()));
    }
    if let Some(notice) = board_mismatch_notice.filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("\n{}\n", notice.trim()));
    }
    if !out.is_empty() {
        out.push('\n');
    }
    if diagnostics.is_empty() {
        return out.trim_end().to_string();
    }
    out.push_str("## 1. Exact Diagnostics\n");
    let mut seen_notes = HashSet::new();
    let mut has_external = false;
    for (idx, diag) in diagnostics.iter().enumerate() {
        let col_str = diag.column.map(|c| format!(":{}", c)).unwrap_or_default();
        let ext_tag = if is_external_library_diag(diag, sketch_dir) {
            has_external = true;
            " [read-only external library]"
        } else {
            ""
        };
        out.push_str(&format!(
            "{}. [{:?}]{} {}:{}{}: {}\n",
            idx + 1,
            diag.severity,
            ext_tag,
            diag.file,
            diag.line,
            col_str,
            diag.message
        ));
        for note in diag.notes.iter().take(4) {
            let norm = note.trim().to_string();
            if !norm.is_empty() && seen_notes.insert(norm.clone()) {
                out.push_str(&format!("   note: {}\n", norm));
            }
        }
    }
    if has_external {
        out.push_str(
            "Note: Diagnostics marked `[read-only external library]` are outside the sketch folder and cannot be patched by `apply_patch`.\n",
        );
    }
    out.trim_end().to_string()
}

pub(super) fn render_source_range_item(range: &FailingSourceRange) -> String {
    let mut out = format!(
        "- `{}` (lines {}-{}):\n```cpp\n",
        range.file, range.start_line, range.end_line
    );
    for cl in &range.lines {
        let marker = if cl.is_target { ">>" } else { "  " };
        out.push_str(&format!("{} {:>4} | {}\n", marker, cl.line, cl.text));
    }
    out.push_str("```");
    out
}

pub(super) fn render_symbol_item(sym: &ResolvedSymbol, include_docs: bool) -> String {
    let lib_label = match (&sym.library, &sym.version) {
        (Some(l), Some(v)) => format!("{} {}", l, v),
        (Some(l), None) => l.clone(),
        _ => "workspace".to_string(),
    };
    let mut out = format!(
        "- `{}` in {} (`{}:{}`):\n```cpp\n",
        sym.symbol, lib_label, sym.header, sym.line
    );
    if include_docs {
        if let Some(docs) = &sym.docs_excerpt {
            out.push_str(docs);
            out.push('\n');
        }
    }
    out.push_str(&sym.declaration);
    out.push_str("\n```");
    out
}

pub(super) fn render_dependent_type_item(dt: &DependentTypeDef) -> String {
    let lib_prefix = dt
        .library
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|l| format!(" in {}", l))
        .unwrap_or_default();
    let mut out = format!(
        "- `{}`{} (`{}:{}`):\n```cpp\n{}\n```",
        dt.name, lib_prefix, dt.header, dt.line, dt.definition
    );
    if !dt.macro_definitions.is_empty() {
        out.push_str("\n  Referenced macro / unit definitions:");
        for m in &dt.macro_definitions {
            out.push_str(&format!(
                "\n  - `#define {} {}` (`{}:{}`)",
                m.name, m.value, m.header, m.line
            ));
        }
    }
    out
}

pub(super) fn render_replacement_hint_item(hint: &SymbolReplacementHint) -> String {
    let target = match &hint.class_name {
        Some(cls) => format!("{}::{}", cls, hint.removed_symbol),
        None => hint.removed_symbol.clone(),
    };
    let mut out = format!("- Removed/missing `{}` -> likely replacement(s):\n", target);
    for sug in &hint.suggestions {
        out.push_str(&format!(
            "  - `{}` (`{}:{}`): `{}`\n",
            sug.symbol, sug.header, sug.line, sug.declaration
        ));
    }
    out.trim_end().to_string()
}

pub(super) fn render_example_snippet_item(ex: &ExampleSnippet) -> String {
    let matched = if ex.matched_symbols.is_empty() {
        String::new()
    } else {
        format!(" [uses: {}]", ex.matched_symbols.join(", "))
    };
    format!(
        "- `{}` (`{}:{}-{}`){}:\n```cpp\n{}\n```",
        ex.library, ex.file, ex.start_line, ex.end_line, matched, ex.snippet
    )
}

pub(super) fn render_libraries_section(
    libraries: &[UsedLibraryInfo],
    includes: &[ResolvedInclude],
    installed_libs: &[InstalledLib],
) -> String {
    let mut out = String::new();
    if !libraries.is_empty() {
        out.push_str("## 7. Installed / Used Libraries\n");
        for lib in libraries.iter().take(12) {
            let ver = lib.version.as_deref().unwrap_or("unknown");
            let path = lib.path.as_deref().unwrap_or("");
            let arch_tag = installed_libs
                .iter()
                .find(|inst| !path.is_empty() && inst.path.to_string_lossy() == path)
                .and_then(|inst| inst.architectures.as_deref())
                .map(|arch| format!(" [arch: {}]", arch))
                .unwrap_or_default();
            out.push_str(&format!("- {} ({}){} {}\n", lib.name, ver, arch_tag, path));
        }
    }
    if !includes.is_empty() {
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str("Resolved #includes:\n");
        for inc in includes.iter().take(12) {
            match (&inc.resolved_library, &inc.version, &inc.header_path) {
                (Some(lib), ver, Some(hp)) => {
                    out.push_str(&format!(
                        "- `{}` -> library `{}` {} (`{}`)\n",
                        inc.header,
                        lib,
                        ver.as_deref().unwrap_or(""),
                        hp
                    ));
                }
                _ => {
                    out.push_str(&format!("- `{}` (unresolved)\n", inc.header));
                }
            }
        }
    }
    out.trim_end().to_string()
}
