use super::repair_pipeline::build_repair_context_with_trace;
use super::types::RepairContext;
use crate::engine::diagnostics::DiagnosticReport;
use std::fs;
use std::path::{Path, PathBuf};

pub fn build_repair_context_with_cached_report(
    sketch_dir: &Path,
    fqbn: Option<&str>,
    raw_logs: &str,
    cached_report: Option<&DiagnosticReport>,
    max_tokens: Option<usize>,
) -> RepairContext {
    build_repair_context_with_roots_cached_impl(
        sketch_dir,
        fqbn,
        raw_logs,
        &[],
        true,
        cached_report,
        max_tokens,
    )
}

pub fn build_repair_context_with_roots_and_budget(
    sketch_dir: &Path,
    fqbn: Option<&str>,
    raw_logs: &str,
    extra_library_roots: &[PathBuf],
    max_tokens: Option<usize>,
) -> RepairContext {
    build_repair_context_with_roots_impl(
        sketch_dir,
        fqbn,
        raw_logs,
        extra_library_roots,
        true,
        max_tokens,
    )
}

pub(super) fn cached_report_matches_sketch(cached: &DiagnosticReport, sketch_dir: &Path) -> bool {
    if cached.diagnostics.is_empty() {
        return false;
    }
    let sketch_canon = fs::canonicalize(sketch_dir).unwrap_or_else(|_| sketch_dir.to_path_buf());
    cached.diagnostics.iter().any(|d| {
        d.abs_path.as_deref().is_some_and(|p| {
            let pb = PathBuf::from(p);
            let cp = fs::canonicalize(&pb).unwrap_or(pb);
            cp.starts_with(&sketch_canon) || cp.starts_with(sketch_dir)
        }) || (!d.file.is_empty()
            && d.file != "linker"
            && d.file != "compiler"
            && sketch_dir.join(&d.file).is_file())
    })
}

pub(super) fn collect_workspace_root_sources(sketch_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(sketch_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if matches!(ext.as_str(), "ino" | "cpp" | "c" | "cc" | "cxx") {
            if let Some(name) = entry.file_name().to_str() {
                out.push(name.to_string());
            }
        }
    }
    out.sort();
    out
}

pub(super) fn build_repair_context_with_roots_impl(
    sketch_dir: &Path,
    fqbn: Option<&str>,
    raw_logs: &str,
    extra_library_roots: &[PathBuf],
    include_global_library_dirs: bool,
    max_tokens: Option<usize>,
) -> RepairContext {
    build_repair_context_with_roots_cached_impl(
        sketch_dir,
        fqbn,
        raw_logs,
        extra_library_roots,
        include_global_library_dirs,
        None,
        max_tokens,
    )
}

pub(super) fn build_repair_context_with_roots_cached_impl(
    sketch_dir: &Path,
    fqbn: Option<&str>,
    raw_logs: &str,
    extra_library_roots: &[PathBuf],
    include_global_library_dirs: bool,
    cached_report: Option<&DiagnosticReport>,
    max_tokens: Option<usize>,
) -> RepairContext {
    let (ctx, _) = build_repair_context_with_trace(
        sketch_dir,
        fqbn,
        raw_logs,
        extra_library_roots,
        include_global_library_dirs,
        cached_report,
        max_tokens,
    );
    ctx
}
