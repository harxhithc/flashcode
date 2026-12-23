use super::render::{
    consolidate_source_ranges, render_dependent_type_item, render_diagnostics_section,
    render_example_snippet_item, render_libraries_section, render_replacement_hint_item,
    render_source_range_item, render_symbol_item,
};
use super::types::{
    ContextPack, DependentTypeDef, ExampleSnippet, InstalledLib, ResolvedInclude, ResolvedSymbol,
    SymbolReplacementHint, DEFAULT_CONTEXT_PACK_TOKEN_BUDGET, MAX_CONTEXT_DIAGNOSTICS,
    MAX_CONTEXT_PACK_TOKEN_BUDGET, MIN_CONTEXT_PACK_TOKEN_BUDGET,
};
use crate::engine::diagnostics::{CompilerDiagnostic, DiagnosticReport, UsedLibraryInfo};
use std::path::Path;

pub(super) struct ContextPackInput<'a> {
    pub(super) sketch_dir: Option<&'a Path>,
    pub(super) board_fqbn: Option<&'a str>,
    pub(super) board_mismatch_notice: Option<&'a str>,
    pub(super) report: &'a DiagnosticReport,
    pub(super) includes: &'a [ResolvedInclude],
    pub(super) symbols: &'a [ResolvedSymbol],
    pub(super) available_member_summaries: &'a [String],
    pub(super) dependent_types: &'a [DependentTypeDef],
    pub(super) replacement_hints: &'a [SymbolReplacementHint],
    pub(super) example_snippets: &'a [ExampleSnippet],
    pub(super) libraries: &'a [UsedLibraryInfo],
    pub(super) installed_libs: &'a [InstalledLib],
    pub(super) token_budget: usize,
}

pub(super) fn build_context_pack(input: ContextPackInput<'_>) -> (ContextPack, String) {
    let ContextPackInput {
        sketch_dir,
        board_fqbn,
        board_mismatch_notice,
        report,
        includes,
        symbols,
        available_member_summaries,
        dependent_types,
        replacement_hints,
        example_snippets,
        libraries,
        installed_libs,
        token_budget,
    } = input;
    let prioritized_diags: Vec<CompilerDiagnostic> = report
        .diagnostics
        .iter()
        .take(MAX_CONTEXT_DIAGNOSTICS)
        .cloned()
        .collect();
    let all_source_ranges = consolidate_source_ranges(&prioritized_diags);

    let mut sections_text: Vec<String> = Vec::new();
    let mut included_sections: Vec<String> = Vec::new();
    let mut omitted_sections: Vec<String> = Vec::new();
    let mut used_tokens = 0usize;

    let try_add_items = |header: &str,
                         section_name: &str,
                         rendered_items: Vec<String>,
                         used_tokens: &mut usize,
                         sections_text: &mut Vec<String>,
                         included_sections: &mut Vec<String>,
                         omitted_sections: &mut Vec<String>|
     -> usize {
        if rendered_items.is_empty() {
            return 0;
        }
        let header_tokens = estimate_tokens(header) + 1;
        if *used_tokens + header_tokens >= token_budget {
            omitted_sections.push(section_name.to_string());
            return 0;
        }
        let mut kept = Vec::new();
        let mut block_tokens = header_tokens;
        for item in rendered_items {
            let item_tokens = estimate_tokens(&item) + 1;
            if *used_tokens + block_tokens + item_tokens <= token_budget {
                block_tokens += item_tokens;
                kept.push(item);
            } else {
                break;
            }
        }
        if kept.is_empty() {
            omitted_sections.push(section_name.to_string());
            return 0;
        }
        let count = kept.len();
        let text = format!("{}\n{}", header, kept.join("\n"));
        *used_tokens += estimate_tokens(&text) + 1;
        sections_text.push(text);
        included_sections.push(section_name.to_string());
        count
    };

    // Priority 1: Exact diagnostics (always retained, clipped only if budget is smaller than diag itself)
    let diag_text = render_diagnostics_section(
        &prioritized_diags,
        board_fqbn,
        sketch_dir,
        board_mismatch_notice,
    );
    let mut kept_diags = prioritized_diags.clone();
    if !diag_text.is_empty() {
        let diag_tokens = estimate_tokens(&diag_text);
        if diag_tokens <= token_budget {
            used_tokens += diag_tokens;
            sections_text.push(diag_text);
            included_sections.push("diagnostics".to_string());
        } else {
            let clipped = truncate_to_token_budget(&diag_text, token_budget);
            used_tokens += estimate_tokens(&clipped);
            sections_text.push(clipped);
            included_sections.push("diagnostics".to_string());
            if kept_diags.len() > 1 {
                kept_diags.truncate(1);
            }
        }
    }

    // Priority 2: Failing source range
    let range_items: Vec<String> = all_source_ranges
        .iter()
        .map(render_source_range_item)
        .collect();
    let kept_range_count = try_add_items(
        "## 2. Failing Source Range",
        "source_ranges",
        range_items,
        &mut used_tokens,
        &mut sections_text,
        &mut included_sections,
        &mut omitted_sections,
    );
    let kept_source_ranges = all_source_ranges[..kept_range_count].to_vec();

    // Priority 3: Candidate / new API signatures (retry without docs if tight on budget)
    let sym_items_with_docs: Vec<String> = symbols
        .iter()
        .map(|s| render_symbol_item(s, true))
        .collect();
    let mut kept_sym_count = try_add_items(
        "## 3. Candidate / Authoritative API Signatures",
        "api_signatures",
        sym_items_with_docs,
        &mut used_tokens,
        &mut sections_text,
        &mut included_sections,
        &mut omitted_sections,
    );
    if kept_sym_count == 0 && !symbols.is_empty() {
        // Retry without docs_excerpt so tight budgets still include the exact signature
        omitted_sections.pop();
        let sym_items_compact: Vec<String> = symbols
            .iter()
            .map(|s| render_symbol_item(s, false))
            .collect();
        kept_sym_count = try_add_items(
            "## 3. Candidate / Authoritative API Signatures",
            "api_signatures",
            sym_items_compact,
            &mut used_tokens,
            &mut sections_text,
            &mut included_sections,
            &mut omitted_sections,
        );
    }
    let kept_api_signatures = symbols[..kept_sym_count].to_vec();

    // Priority 3b: Actual public members of resolved Tier-1 classes missing a requested member
    if !available_member_summaries.is_empty() {
        try_add_items(
            "## 3b. Actual Available Members (Resolved Library)",
            "available_members",
            available_member_summaries.to_vec(),
            &mut used_tokens,
            &mut sections_text,
            &mut included_sections,
            &mut omitted_sections,
        );
    }

    // Priority 4: Fields of types used in that signature
    let dt_items: Vec<String> = dependent_types
        .iter()
        .map(render_dependent_type_item)
        .collect();
    let kept_dt_count = try_add_items(
        "## 4. Dependent Type Fields",
        "dependent_types",
        dt_items,
        &mut used_tokens,
        &mut sections_text,
        &mut included_sections,
        &mut omitted_sections,
    );
    let kept_dependent_types = dependent_types[..kept_dt_count].to_vec();

    // Priority 5: Removed-symbol replacement hints
    let hint_items: Vec<String> = replacement_hints
        .iter()
        .map(render_replacement_hint_item)
        .collect();
    let kept_hint_count = try_add_items(
        "## 5. Removed-Symbol Replacement Hints",
        "replacement_hints",
        hint_items,
        &mut used_tokens,
        &mut sections_text,
        &mut included_sections,
        &mut omitted_sections,
    );
    let kept_replacement_hints = replacement_hints[..kept_hint_count].to_vec();

    // Priority 6: Installed library example snippets
    let ex_items: Vec<String> = example_snippets
        .iter()
        .map(render_example_snippet_item)
        .collect();
    let kept_ex_count = try_add_items(
        "## 6. Installed Library Usage Examples",
        "example_snippets",
        ex_items,
        &mut used_tokens,
        &mut sections_text,
        &mut included_sections,
        &mut omitted_sections,
    );
    let kept_example_snippets = example_snippets[..kept_ex_count].to_vec();

    // Priority 7: Full library list and paths (only if remaining budget allows)
    let libs_text = render_libraries_section(libraries, includes, installed_libs);
    let mut kept_libs = Vec::new();
    let mut kept_includes = Vec::new();
    if !libs_text.is_empty() {
        let libs_tokens = estimate_tokens(&libs_text) + 1;
        if used_tokens + libs_tokens <= token_budget {
            sections_text.push(libs_text);
            included_sections.push("libraries".to_string());
            kept_libs = libraries.to_vec();
            kept_includes = includes.to_vec();
        } else {
            omitted_sections.push("libraries".to_string());
        }
    }

    let mut prompt_context = sections_text.join("\n\n").trim().to_string();
    if estimate_tokens(&prompt_context) > token_budget {
        prompt_context = truncate_to_token_budget(&prompt_context, token_budget);
    }
    let estimated_tokens = estimate_tokens(&prompt_context);

    let pack = ContextPack {
        token_budget,
        estimated_tokens,
        included_sections,
        omitted_sections,
        diagnostics: kept_diags,
        source_ranges: kept_source_ranges,
        api_signatures: kept_api_signatures,
        dependent_types: kept_dependent_types,
        replacement_hints: kept_replacement_hints,
        example_snippets: kept_example_snippets,
        libraries: kept_libs,
        includes: kept_includes,
    };

    (pack, prompt_context)
}

pub fn estimate_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    text.chars().count().div_ceil(4)
}

pub(super) fn clamp_token_budget(raw: Option<usize>) -> usize {
    match raw {
        Some(v) => v.clamp(MIN_CONTEXT_PACK_TOKEN_BUDGET, MAX_CONTEXT_PACK_TOKEN_BUDGET),
        None => DEFAULT_CONTEXT_PACK_TOKEN_BUDGET,
    }
}

pub(super) fn truncate_to_token_budget(text: &str, max_tokens: usize) -> String {
    if estimate_tokens(text) <= max_tokens {
        return text.to_string();
    }
    let max_chars = max_tokens.saturating_mul(4);
    if max_chars == 0 {
        return String::new();
    }
    let marker = "\n...[truncated]";
    if max_chars <= marker.len() + 8 {
        return text.chars().take(max_chars).collect();
    }
    let target_chars = max_chars - marker.len();
    let mut clipped: String = text.chars().take(target_chars).collect();
    if let Some(last_nl) = clipped.rfind('\n') {
        if last_nl > target_chars / 2 {
            clipped.truncate(last_nl);
        }
    }
    clipped.push_str(marker);
    clipped
}
