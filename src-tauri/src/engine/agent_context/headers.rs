use super::diagnostics_query::clean_cpp_class_name;
use super::types::{
    CachedHeader, InstalledLib, MissingMemberQuery, ResolvedInclude, ResolvedSymbol,
    SymbolReplacementHint,
};
use crate::engine::dependencies::resolve_user_libraries_dirs;
use crate::engine::diagnostics::{UsedLibraryInfo, UsedPlatformInfo};
use crate::engine::library_scan::{collect_headers_in_dir, read_library_properties};
use crate::engine::platform::resolve_arduino_data_dirs;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

fn append_headers_from_dir(
    dir: &Path,
    lib: Option<&InstalledLib>,
    seen_paths: &mut HashSet<PathBuf>,
    cached: &mut Vec<CachedHeader>,
) {
    let mut headers = Vec::new();
    collect_headers_in_dir(dir, dir, 0, &mut headers);
    if lib.is_some() {
        headers.sort_by(|a, b| a.1.cmp(&b.1));
    }
    for (abs_path, rel_path) in headers {
        if !seen_paths.insert(abs_path.clone()) {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&abs_path) {
            cached.push(CachedHeader {
                lib_name: lib.map(|l| l.name.clone()).unwrap_or_default(),
                lib_version: lib.map(|l| l.version.clone()).unwrap_or_default(),
                lib_dir: lib
                    .map(|l| l.path.to_string_lossy().to_string())
                    .unwrap_or_default(),
                rel_path,
                abs_path,
                content,
            });
        }
    }
}

pub(super) fn append_headers_for_libs(
    libs: &[&InstalledLib],
    seen_paths: &mut HashSet<PathBuf>,
    cached: &mut Vec<CachedHeader>,
) {
    for lib in libs {
        append_headers_from_dir(&lib.path, Some(lib), seen_paths, cached);
    }
}

pub(super) fn append_sketch_headers(
    sketch_dir: &Path,
    seen_paths: &mut HashSet<PathBuf>,
    cached: &mut Vec<CachedHeader>,
) {
    append_headers_from_dir(sketch_dir, None, seen_paths, cached);
}

pub(super) fn collect_included_lib_dirs(
    includes: &[ResolvedInclude],
    used_libraries: &[UsedLibraryInfo],
) -> HashSet<String> {
    let mut dirs: HashSet<String> = includes
        .iter()
        .filter_map(|i| i.install_dir.clone())
        .collect();
    for used in used_libraries {
        if let Some(p) = &used.path {
            if !p.trim().is_empty() {
                dirs.insert(p.clone());
            }
        }
    }
    dirs
}

pub(super) fn diagnostics_satisfied_by_headers(
    included_dirs: &HashSet<String>,
    symbol_queries: &[String],
    missing_member_queries: &[MissingMemberQuery],
    symbols: &[ResolvedSymbol],
    replacement_hints: &[SymbolReplacementHint],
) -> bool {
    if included_dirs.is_empty() {
        return false;
    }

    for q in symbol_queries {
        let in_symbols = symbols.iter().any(|s| s.symbol == *q);
        let in_hints = if let Some((cls, mem)) = q.split_once("::") {
            let cls_clean = clean_cpp_class_name(cls);
            replacement_hints.iter().any(|h| {
                h.removed_symbol == mem
                    && !h.suggestions.is_empty()
                    && h.class_name.as_deref().is_none_or(|hc| hc == cls_clean)
            })
        } else {
            replacement_hints
                .iter()
                .any(|h| h.removed_symbol == *q && !h.suggestions.is_empty())
        };
        if !in_symbols && !in_hints {
            return false;
        }
    }

    for mm in missing_member_queries {
        let in_hints = replacement_hints.iter().any(|h| {
            h.removed_symbol == mm.member_name
                && !h.suggestions.is_empty()
                && (mm.class_name.is_none() || h.class_name == mm.class_name)
        });
        let in_symbols = symbols.iter().any(|s| {
            s.symbol == mm.member_name || s.symbol.ends_with(&format!("::{}", mm.member_name))
        });
        if !in_hints && !in_symbols {
            return false;
        }
    }

    true
}

pub(super) fn collect_installed_libs_from_dir(
    root: &Path,
    is_core: bool,
    out: &mut Vec<InstalledLib>,
) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if dir_name.starts_with('.') {
            continue;
        }
        let has_marker = path.join("library.properties").is_file()
            || path.join("src").is_dir()
            || path.join("headers").is_dir();
        if !has_marker {
            continue;
        }
        let props = read_library_properties(&path);
        let name = props
            .get("name")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(dir_name);
        let version = props
            .get("version")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let architectures = props
            .get("architectures")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        out.push(InstalledLib {
            name,
            version,
            path,
            is_core,
            architectures,
        });
    }
}

fn paths_match(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn parse_fqbn_vendor_arch(fqbn: Option<&str>) -> Option<(String, String)> {
    let mut parts = fqbn?.trim().split(':');
    let vendor = parts.next()?.trim();
    let arch = parts.next()?.trim();
    if vendor.is_empty() || arch.is_empty() {
        return None;
    }
    Some((vendor.to_ascii_lowercase(), arch.to_ascii_lowercase()))
}

pub(super) fn discover_installed_libs(
    extra_roots: &[PathBuf],
    include_global_library_dirs: bool,
    used_platforms: &[UsedPlatformInfo],
    fqbn: Option<&str>,
) -> Vec<InstalledLib> {
    let mut libs = Vec::new();
    for root in extra_roots {
        collect_installed_libs_from_dir(root, false, &mut libs);
    }
    if !include_global_library_dirs {
        let mut seen = HashSet::new();
        libs.retain(|l| seen.insert(l.path.clone()));
        return libs;
    }
    for dir in resolve_user_libraries_dirs() {
        collect_installed_libs_from_dir(&dir, false, &mut libs);
    }
    let explicit_platform_paths: Vec<PathBuf> = used_platforms
        .iter()
        .filter_map(|p| p.path.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect();
    let target_vendor_arch = parse_fqbn_vendor_arch(fqbn);

    for data_dir in resolve_arduino_data_dirs() {
        collect_installed_libs_from_dir(&data_dir.join("libraries"), false, &mut libs);
        let packages_dir = data_dir.join("packages");
        if let Ok(pkgs) = fs::read_dir(&packages_dir) {
            for pkg in pkgs.flatten() {
                let pkg_name = pkg.file_name().to_string_lossy().to_ascii_lowercase();
                let hw_dir = pkg.path().join("hardware");
                if let Ok(arches) = fs::read_dir(&hw_dir) {
                    for arch in arches.flatten() {
                        let arch_name = arch.file_name().to_string_lossy().to_ascii_lowercase();
                        let Ok(vers) = fs::read_dir(arch.path()) else {
                            continue;
                        };
                        let mut ver_paths: Vec<PathBuf> = vers
                            .flatten()
                            .map(|e| e.path())
                            .filter(|p| p.is_dir())
                            .collect();
                        ver_paths.sort();

                        let selected_vers: Vec<PathBuf> = if !explicit_platform_paths.is_empty() {
                            ver_paths
                                .into_iter()
                                .filter(|vp| {
                                    explicit_platform_paths.iter().any(|ep| paths_match(vp, ep))
                                })
                                .collect()
                        } else if let Some((ref tv, ref ta)) = target_vendor_arch {
                            if pkg_name == *tv && arch_name == *ta {
                                // Only index the latest installed version for the target arch.
                                ver_paths.into_iter().last().into_iter().collect()
                            } else {
                                Vec::new()
                            }
                        } else {
                            ver_paths
                        };

                        for vp in selected_vers {
                            let libs_dir = vp.join("libraries");
                            if libs_dir.is_dir() {
                                collect_installed_libs_from_dir(&libs_dir, true, &mut libs);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut seen = HashSet::new();
    libs.retain(|l| seen.insert(l.path.clone()));
    libs
}

pub(crate) fn is_example_source_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "ino" | "cpp" | "c" | "cc" | "cxx" | "h" | "hpp"
            )
        })
}
