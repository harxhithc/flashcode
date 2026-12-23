use super::context_pack::{build_context_pack, clamp_token_budget, ContextPackInput};
use super::cpp_symbols::{build_class_bases_map, parse_class_decl_header, resolve_symbols_in_libs};
use super::diagnostics_query::{
    extract_missing_member_queries, extract_symbol_queries_from_diagnostics,
};
use super::examples::extract_example_snippets;
use super::headers::{
    append_headers_for_libs, append_sketch_headers, collect_included_lib_dirs,
    diagnostics_satisfied_by_headers, discover_installed_libs,
};
use super::includes::{extract_includes_with_local_flags, resolve_includes};
use super::render::is_external_library_diag;
use super::repair_api::{cached_report_matches_sketch, collect_workspace_root_sources};
use super::similarity::{collect_available_member_summaries, resolve_removed_symbol_hints};
use super::type_defs::resolve_dependent_types;
use super::types::{CachedHeader, InstalledLib, MissingMemberQuery, RepairContext, ResolvedSymbol};
use crate::engine::board_db::{classify_fqbn, BoardFamily};
use crate::engine::diagnostics::{parse_compiler_diagnostics, DiagnosticReport, UsedLibraryInfo};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Default)]
pub(super) struct RepairHeaderScanTrace {
    loaded_lib_dirs: Vec<String>,
    loaded_core_lib_dirs: Vec<String>,
}

fn collect_declared_classes(headers: &[CachedHeader]) -> HashSet<String> {
    let mut classes = HashSet::new();
    for hdr in headers {
        for line in hdr.content.lines() {
            if let Some((cls, _, _)) = parse_class_decl_header(line.trim()) {
                classes.insert(cls);
            }
        }
    }
    classes
}

fn filter_queries_needing_extra_libs(
    report: &DiagnosticReport,
    sketch_dir: &Path,
    symbol_queries: &[String],
    missing_member_queries: &[MissingMemberQuery],
    tier1_classes: &HashSet<String>,
) -> (Vec<String>, Vec<MissingMemberQuery>) {
    // Queries for symbols referenced only inside read-only external library headers
    // (e.g. ServoTimers.h missing an ESP32 macro) must not scan unrelated user libs like FastLED.
    let mut external_only_tokens = HashSet::new();
    let mut sketch_messages = String::new();
    for diag in &report.diagnostics {
        if is_external_library_diag(diag, Some(sketch_dir)) {
            for q in symbol_queries {
                if diag.message.contains(q.as_str()) {
                    external_only_tokens.insert(q.as_str());
                }
            }
        } else {
            sketch_messages.push_str(&diag.message);
            sketch_messages.push('\n');
        }
    }

    let remaining_symbols: Vec<String> = symbol_queries
        .iter()
        .filter(|q| {
            if let Some((cls, _)) = q.split_once("::") {
                if tier1_classes.contains(cls.trim()) {
                    return false;
                }
            }
            !(external_only_tokens.contains(q.as_str()) && !sketch_messages.contains(q.as_str()))
        })
        .cloned()
        .collect();

    let remaining_missing: Vec<MissingMemberQuery> = missing_member_queries
        .iter()
        .filter(|mm| {
            mm.class_name
                .as_deref()
                .is_none_or(|cls| !tier1_classes.contains(cls))
        })
        .cloned()
        .collect();

    (remaining_symbols, remaining_missing)
}

fn detect_board_mismatch_notice(
    fqbn: Option<&str>,
    report: &DiagnosticReport,
    sketch_dir: &Path,
    failing_files: &[String],
    libraries: &[UsedLibraryInfo],
    installed_libs: &[InstalledLib],
) -> Option<String> {
    let fqbn_str = fqbn?.trim();
    if fqbn_str.is_empty() {
        return None;
    }
    let family = classify_fqbn(fqbn_str);
    if matches!(family, BoardFamily::Avr | BoardFamily::Other) {
        return None;
    }

    let mut signals: Vec<String> = Vec::new();
    let mut hard_arch_mismatch = false;

    for lib in libraries {
        let Some(lib_path) = lib.path.as_deref() else {
            continue;
        };
        if let Some(inst) = installed_libs
            .iter()
            .find(|i| i.path.to_string_lossy() == lib_path)
        {
            if let Some(arch) = inst.architectures.as_deref() {
                let arch_lower = arch.to_ascii_lowercase();
                if arch_lower.contains("avr")
                    && !arch_lower.contains('*')
                    && !arch_lower.contains(&format!("{:?}", family).to_ascii_lowercase())
                    && !arch_lower.contains("esp32")
                {
                    hard_arch_mismatch = true;
                    signals.push(format!("{} (arch: {})", lib.name, arch));
                }
            }
        }
        if lib.name.eq_ignore_ascii_case("Servo")
            && matches!(
                family,
                BoardFamily::Esp32
                    | BoardFamily::Esp32S2
                    | BoardFamily::Esp32S3
                    | BoardFamily::Esp32C3
                    | BoardFamily::Esp32C6
                    | BoardFamily::Esp32H2
                    | BoardFamily::Esp32C2
            )
            && report.diagnostics.iter().any(|d| {
                d.file.contains("ServoTimers.h")
                    || d.message.contains("SOC_LEDC_TIMER_BIT_WIDE_NUM")
            })
        {
            hard_arch_mismatch = true;
            if !signals.iter().any(|s| s.starts_with("Servo")) {
                signals.push("<Servo.h> ESP32 core incompatibility".to_string());
            }
        }
    }

    if report
        .diagnostics
        .iter()
        .any(|d| d.message.contains("EEPROMClass") && d.message.contains("'update'"))
    {
        signals.push("EEPROM.update() (AVR API)".to_string());
    }

    let mut checked_sketch = false;
    for rel in failing_files {
        if checked_sketch {
            break;
        }
        if let Ok(src) = fs::read_to_string(sketch_dir.join(rel)) {
            checked_sketch = true;
            if src.contains("5.0 / 1023.0") || src.contains("5.0/1023.0") {
                signals.push("5V/10-bit ADC scaling (5.0 / 1023.0)".to_string());
            }
            if src.contains("analogRead(A0)") || src.contains("= A0;") || src.contains("= A0 ") {
                signals.push("AVR pin A0".to_string());
            }
        }
    }

    if signals.len() >= 2 || (hard_arch_mismatch && !signals.is_empty()) {
        Some(format!(
            "Possible board mismatch: target is `{}` ({:?}), but the sketch/libraries use AVR/Arduino Uno idioms ({}). Ask the user first whether they meant to switch the target board (e.g., Arduino Uno) before rewriting pins or APIs.",
            fqbn_str,
            family,
            signals.join(", ")
        ))
    } else {
        None
    }
}

pub(super) fn build_repair_context_with_trace(
    sketch_dir: &Path,
    fqbn: Option<&str>,
    raw_logs: &str,
    extra_library_roots: &[PathBuf],
    include_global_library_dirs: bool,
    cached_report: Option<&DiagnosticReport>,
    max_tokens: Option<usize>,
) -> (RepairContext, RepairHeaderScanTrace) {
    let mut report = if raw_logs.trim().is_empty() {
        cached_report
            .filter(|c| !c.success && cached_report_matches_sketch(c, sketch_dir))
            .cloned()
            .unwrap_or_else(|| parse_compiler_diagnostics(raw_logs, Some(sketch_dir), false))
    } else {
        parse_compiler_diagnostics(raw_logs, Some(sketch_dir), false)
    };
    if report.used_libraries.is_empty() {
        if let Some(cached) = cached_report {
            if !cached.used_libraries.is_empty() && cached_report_matches_sketch(cached, sketch_dir)
            {
                report.used_libraries = cached.used_libraries.clone();
                if report.used_platforms.is_empty() {
                    report.used_platforms = cached.used_platforms.clone();
                }
            }
        }
    }

    let libs = discover_installed_libs(
        extra_library_roots,
        include_global_library_dirs,
        &report.used_platforms,
        fqbn,
    );

    let mut failing_files: Vec<String> = Vec::new();
    for d in &report.diagnostics {
        if !d.file.is_empty()
            && d.file != "linker"
            && d.file != "compiler"
            && !is_external_library_diag(d, Some(sketch_dir))
            && !failing_files.contains(&d.file)
        {
            failing_files.push(d.file.clone());
        }
    }
    if failing_files.is_empty() {
        failing_files = collect_workspace_root_sources(sketch_dir);
    }

    let extracted_includes = extract_includes_with_local_flags(sketch_dir, &failing_files);
    let external_include_headers: Vec<String> = extracted_includes
        .into_iter()
        .filter(|(_, is_local)| !*is_local)
        .map(|(h, _)| h)
        .collect();
    let includes = resolve_includes(&external_include_headers, &libs, &report.used_libraries);

    let included_dirs = collect_included_lib_dirs(&includes, &report.used_libraries);
    let symbol_queries = extract_symbol_queries_from_diagnostics(&report);
    let missing_member_queries = extract_missing_member_queries(&report);

    let mut seen_header_paths = HashSet::new();
    let mut cached_headers = Vec::new();
    let mut scan_trace = RepairHeaderScanTrace::default();

    let mut load_and_resolve =
        |tier_libs: &[&InstalledLib], include_sketch: bool, queries: &[String]| {
            for l in tier_libs {
                let p = l.path.to_string_lossy().to_string();
                scan_trace.loaded_lib_dirs.push(p.clone());
                if l.is_core {
                    scan_trace.loaded_core_lib_dirs.push(p);
                }
            }
            append_headers_for_libs(tier_libs, &mut seen_header_paths, &mut cached_headers);
            if include_sketch {
                append_sketch_headers(sketch_dir, &mut seen_header_paths, &mut cached_headers);
            }
            let bases_map = build_class_bases_map(&cached_headers);
            let symbols = resolve_symbols_in_libs(queries, &includes, &cached_headers, &bases_map);
            let hints = resolve_removed_symbol_hints(&report, &cached_headers, &bases_map);
            let classes = if include_sketch {
                collect_declared_classes(&cached_headers)
            } else {
                HashSet::new()
            };
            (symbols, hints, bases_map, classes)
        };

    // Tier 1: Resolved / included libraries + local sketch headers
    let primary_libs: Vec<&InstalledLib> = libs
        .iter()
        .filter(|l| included_dirs.contains(&l.path.to_string_lossy().to_string()))
        .collect();
    let (mut symbols, mut replacement_hints, mut bases_map, tier1_classes) =
        load_and_resolve(&primary_libs, true, &symbol_queries);
    let has_unresolved_include = includes.iter().any(|i| i.resolved_library.is_none());
    let (extra_symbol_queries, extra_missing_queries) = filter_queries_needing_extra_libs(
        &report,
        sketch_dir,
        &symbol_queries,
        &missing_member_queries,
        &tier1_classes,
    );
    let needs_extra_lookup = has_unresolved_include
        || !diagnostics_satisfied_by_headers(
            &included_dirs,
            &extra_symbol_queries,
            &extra_missing_queries,
            &symbols,
            &replacement_hints,
        );

    if needs_extra_lookup && (!extra_symbol_queries.is_empty() || !extra_missing_queries.is_empty())
    {
        // Tier 2: Unrelated user / builtin libraries only for queries unresolved by Tier 1
        let extra_user_libs: Vec<&InstalledLib> = libs
            .iter()
            .filter(|l| {
                !l.is_core && !included_dirs.contains(&l.path.to_string_lossy().to_string())
            })
            .collect();
        if !extra_user_libs.is_empty() {
            let unresolved_syms: Vec<String> = extra_symbol_queries
                .iter()
                .filter(|q| !symbols.iter().any(|s| s.symbol == **q))
                .cloned()
                .collect();
            let (extra_syms, extra_hints, next_bases, _) =
                load_and_resolve(&extra_user_libs, false, &unresolved_syms);
            symbols.extend(extra_syms);
            for h in extra_hints {
                if !replacement_hints.iter().any(|ex| {
                    ex.class_name == h.class_name && ex.removed_symbol == h.removed_symbol
                }) {
                    replacement_hints.push(h);
                }
            }
            bases_map = next_bases;
        }

        // Tier 3: Target-platform core headers only when user headers could not satisfy diagnostics
        if !diagnostics_satisfied_by_headers(
            &included_dirs,
            &extra_symbol_queries,
            &extra_missing_queries,
            &symbols,
            &replacement_hints,
        ) {
            let extra_core_libs: Vec<&InstalledLib> = libs
                .iter()
                .filter(|l| {
                    l.is_core && !included_dirs.contains(&l.path.to_string_lossy().to_string())
                })
                .collect();
            if !extra_core_libs.is_empty() {
                let unresolved_syms: Vec<String> = extra_symbol_queries
                    .iter()
                    .filter(|q| !symbols.iter().any(|s| s.symbol == **q))
                    .cloned()
                    .collect();
                let (core_syms, core_hints, next_bases, _) =
                    load_and_resolve(&extra_core_libs, false, &unresolved_syms);
                symbols.extend(core_syms);
                for h in core_hints {
                    if !replacement_hints.iter().any(|ex| {
                        ex.class_name == h.class_name && ex.removed_symbol == h.removed_symbol
                    }) {
                        replacement_hints.push(h);
                    }
                }
                bases_map = next_bases;
            }
        }
    }

    let available_member_summaries = collect_available_member_summaries(
        &report,
        &cached_headers,
        &bases_map,
        &replacement_hints,
    );

    // Collect dependent types from both resolved API signatures and top replacement candidates
    let mut symbols_for_types = symbols.clone();
    for hint in &replacement_hints {
        if let Some(top) = hint.suggestions.first() {
            symbols_for_types.push(ResolvedSymbol {
                symbol: top.symbol.clone(),
                library: None,
                version: None,
                header: top.header.clone(),
                abs_path: String::new(),
                line: top.line,
                declaration: top.declaration.clone(),
                docs_excerpt: top.docs_excerpt.clone(),
            });
        }
    }
    let dependent_types = resolve_dependent_types(&symbols_for_types, &report, &cached_headers);
    let example_snippets = extract_example_snippets(
        &includes,
        &libs,
        &symbols,
        &dependent_types,
        &replacement_hints,
    );

    let mut merged_libraries = report.used_libraries.clone();
    for inc in &includes {
        if let Some(lib_name) = &inc.resolved_library {
            if !merged_libraries.iter().any(|l| l.name == *lib_name) {
                merged_libraries.push(UsedLibraryInfo {
                    name: lib_name.clone(),
                    version: inc.version.clone(),
                    path: inc.install_dir.clone(),
                    header: Some(inc.header.clone()),
                });
            }
        }
    }

    let board_mismatch_notice = detect_board_mismatch_notice(
        fqbn,
        &report,
        sketch_dir,
        &failing_files,
        &merged_libraries,
        &libs,
    );

    let token_budget = clamp_token_budget(max_tokens);
    let (context_pack, prompt_context) = build_context_pack(ContextPackInput {
        sketch_dir: Some(sketch_dir),
        board_fqbn: fqbn,
        board_mismatch_notice: board_mismatch_notice.as_deref(),
        report: &report,
        includes: &includes,
        symbols: &symbols,
        available_member_summaries: &available_member_summaries,
        dependent_types: &dependent_types,
        replacement_hints: &replacement_hints,
        example_snippets: &example_snippets,
        libraries: &merged_libraries,
        installed_libs: &libs,
        token_budget,
    });

    let ctx = RepairContext {
        board_fqbn: fqbn.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        report,
        includes,
        symbols,
        libraries: merged_libraries,
        context_pack: Some(context_pack),
        prompt_context,
    };
    (ctx, scan_trace)
}
