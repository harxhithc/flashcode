use super::types::{InstalledLib, ResolvedInclude, MAX_LOCAL_INCLUDE_FILES};
use crate::engine::diagnostics::UsedLibraryInfo;
use crate::engine::library_scan::collect_headers_in_dir;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};

fn resolve_local_sketch_include(
    sketch_canon: &Path,
    sketch_dir: &Path,
    current_file: &Path,
    include_rel: &str,
) -> Option<PathBuf> {
    let rel = include_rel.trim().replace('\\', "/");
    if rel.is_empty() {
        return None;
    }
    let rel_path = Path::new(&rel);
    if rel_path.is_absolute() {
        return None;
    }
    let mut candidates = Vec::new();
    if let Some(parent) = current_file.parent() {
        candidates.push(parent.join(rel_path));
    }
    candidates.push(sketch_dir.join(rel_path));
    candidates.push(sketch_dir.join("src").join(rel_path));

    for cand in candidates {
        if let Ok(canon) = fs::canonicalize(&cand) {
            if canon.starts_with(sketch_canon) && canon.is_file() {
                return Some(canon);
            }
        }
    }
    None
}

fn parse_include_directive(line: &str) -> Option<(String, bool)> {
    let trimmed = line.trim();
    let after_hash = trimmed.strip_prefix('#')?.trim_start();
    let after_include = after_hash.strip_prefix("include")?.trim_start();
    if let Some(rest) = after_include.strip_prefix('<') {
        let h = rest.split('>').next()?.trim();
        return (!h.is_empty()).then(|| (h.to_string(), false));
    }
    if let Some(rest) = after_include.strip_prefix('"') {
        let h = rest.split('"').next()?.trim();
        return (!h.is_empty()).then(|| (h.to_string(), true));
    }
    None
}

pub(super) fn extract_includes_with_local_flags(
    sketch_dir: &Path,
    files: &[String],
) -> Vec<(String, bool)> {
    let sketch_canon = fs::canonicalize(sketch_dir).unwrap_or_else(|_| sketch_dir.to_path_buf());
    let mut headers: Vec<(String, bool)> = Vec::new();
    let mut seen_headers = HashSet::new();
    let mut visited_files = HashSet::new();
    let mut queue: VecDeque<PathBuf> = VecDeque::new();

    for rel in files {
        let joined = sketch_dir.join(rel);
        let canon = fs::canonicalize(&joined).unwrap_or(joined);
        if visited_files.insert(canon.clone()) {
            queue.push_back(canon);
        }
    }

    let mut processed = 0usize;
    while let Some(file_path) = queue.pop_front() {
        if processed >= MAX_LOCAL_INCLUDE_FILES {
            break;
        }
        processed += 1;
        let Ok(content) = fs::read_to_string(&file_path) else {
            continue;
        };
        for line in content.lines().take(400) {
            let Some((h, is_quoted)) = parse_include_directive(line) else {
                continue;
            };
            let local_target = if is_quoted {
                resolve_local_sketch_include(&sketch_canon, sketch_dir, &file_path, &h)
            } else {
                None
            };
            let is_local = local_target.is_some();
            if let Some(local_path) = local_target {
                if visited_files.len() < MAX_LOCAL_INCLUDE_FILES
                    && visited_files.insert(local_path.clone())
                {
                    queue.push_back(local_path);
                }
            }
            if seen_headers.insert(h.clone()) {
                headers.push((h, is_local));
            }
        }
    }
    headers
}

#[cfg(test)]
pub(super) fn extract_includes_from_files(sketch_dir: &Path, files: &[String]) -> Vec<String> {
    extract_includes_with_local_flags(sketch_dir, files)
        .into_iter()
        .map(|(h, _)| h)
        .collect()
}

fn find_header_in_lib(
    lib: &InstalledLib,
    header: &str,
    header_base: &str,
    match_suffix: bool,
) -> Option<String> {
    let mut hdrs = Vec::new();
    collect_headers_in_dir(&lib.path, &lib.path, 0, &mut hdrs);
    hdrs.into_iter().find_map(|(_, rel)| {
        let matches = rel.eq_ignore_ascii_case(header)
            || (match_suffix
                && rel
                    .to_ascii_lowercase()
                    .ends_with(&format!("/{}", header_base)))
            || Path::new(&rel)
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.eq_ignore_ascii_case(header_base));
        matches.then_some(rel)
    })
}

pub(super) fn resolve_includes(
    include_headers: &[String],
    libs: &[InstalledLib],
    used_libraries: &[UsedLibraryInfo],
) -> Vec<ResolvedInclude> {
    let mut resolved = Vec::new();

    for header in include_headers {
        let header_base = Path::new(header)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(header.as_str())
            .to_ascii_lowercase();

        let mut matched: Option<(&InstalledLib, String)> = None;

        // 1. Check compiler-reported used libraries first
        for used in used_libraries {
            if let Some(lib_path) = &used.path {
                if let Some(lib) = libs.iter().find(|l| l.path.to_string_lossy() == *lib_path) {
                    if let Some(rel) = find_header_in_lib(lib, header, &header_base, true) {
                        matched = Some((lib, rel));
                        break;
                    }
                }
            }
        }

        // 2. Fallback: scan discovered installed libraries
        if matched.is_none() {
            let stem = Path::new(header)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut ordered: Vec<&InstalledLib> = libs.iter().collect();
            ordered.sort_by_key(|l| {
                let lname = l.name.to_ascii_lowercase();
                if lname == stem {
                    0
                } else if lname.contains(&stem) || stem.contains(&lname) {
                    1
                } else {
                    2
                }
            });

            for lib in ordered {
                if let Some(rel) = find_header_in_lib(lib, header, &header_base, false) {
                    matched = Some((lib, rel));
                    break;
                }
            }
        }

        if let Some((lib, rel)) = matched {
            resolved.push(ResolvedInclude {
                header: header.clone(),
                resolved_library: Some(lib.name.clone()),
                version: (!lib.version.is_empty()).then(|| lib.version.clone()),
                install_dir: Some(lib.path.to_string_lossy().to_string()),
                header_path: Some(rel),
            });
        } else {
            resolved.push(ResolvedInclude {
                header: header.clone(),
                resolved_library: None,
                version: None,
                install_dir: None,
                header_path: None,
            });
        }
    }

    resolved
}
