use std::collections::HashSet;
use std::fs;
use std::path::Path;

fn is_sketch_source_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("ino" | "pde" | "cpp" | "cc" | "cxx" | "c" | "h" | "hpp" | "hh" | "hxx")
    )
}

fn collect_unopened_sketch_sources_inner(
    root: &Path,
    dir: &Path,
    depth: usize,
    open_local_names: &HashSet<String>,
    out: &mut Vec<String>,
) {
    if depth == 0 || out.len() >= 64 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.eq_ignore_ascii_case("build") {
            continue;
        }
        if path.is_dir() {
            collect_unopened_sketch_sources_inner(root, &path, depth - 1, open_local_names, out);
        } else if path.is_file() && is_sketch_source_file(&path) {
            let rel = path
                .strip_prefix(root)
                .ok()
                .and_then(|p| p.to_str())
                .map(|s| s.replace('\\', "/").to_ascii_lowercase())
                .unwrap_or_default();
            let base = name.to_ascii_lowercase();
            if open_local_names.contains(&rel) || open_local_names.contains(&base) {
                continue;
            }
            if let Ok(meta) = fs::metadata(&path) {
                if meta.len() > 512 * 1024 {
                    continue;
                }
            }
            if let Ok(content) = fs::read_to_string(&path) {
                if !content.is_empty() {
                    out.push(content);
                }
            }
        }
    }
}

pub(super) fn collect_unopened_sketch_sources(
    sketch_dir: &Path,
    open_local_names: &HashSet<String>,
) -> Vec<String> {
    let mut out = Vec::new();
    if sketch_dir.is_dir() {
        collect_unopened_sketch_sources_inner(
            sketch_dir,
            sketch_dir,
            2,
            open_local_names,
            &mut out,
        );
    }
    out
}
