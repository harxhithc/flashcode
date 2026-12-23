use super::super::curated_headers::lookup_curated_header;
use super::super::registry_index::{load_registry_index_from_roots_with_cache, RegistryIndex};
use super::super::{strip_header_ext, DependencyEngine, HeaderResolution, IncludeDirective};
use crate::engine::library_scan::is_header_filename;
use crate::engine::platform::{resolve_app_config_dir, resolve_arduino_data_dirs};
use std::collections::HashMap;
use std::path::Path;

impl DependencyEngine {
    pub(super) fn extract_include_directives(code: &str) -> Vec<IncludeDirective> {
        let mut directives: Vec<IncludeDirective> = Vec::new();
        let mut seen_idx: HashMap<String, usize> = HashMap::new();
        let mut in_block_comment = false;

        for raw_line in code.lines() {
            let mut line = raw_line.trim();
            if in_block_comment {
                if let Some(end_idx) = line.find("*/") {
                    line = line[end_idx + 2..].trim();
                    in_block_comment = false;
                } else {
                    continue;
                }
            }
            while line.starts_with("/*") {
                if let Some(end_idx) = line.find("*/") {
                    line = line[end_idx + 2..].trim();
                } else {
                    in_block_comment = true;
                    line = "";
                    break;
                }
            }
            if line.is_empty() || line.starts_with("//") {
                continue;
            }
            let Some(after_hash) = line.strip_prefix('#') else {
                continue;
            };
            let after_include = after_hash.trim_start();
            let Some(rest) = after_include.strip_prefix("include") else {
                continue;
            };
            // Ensure `#include` isn't e.g. `#included`
            if rest
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                continue;
            }
            let rest = rest.trim_start();

            let (extracted, is_quoted) = if let Some(after_lt) = rest.strip_prefix('<') {
                (after_lt.find('>').map(|end| &after_lt[..end]), false)
            } else if let Some(after_qt) = rest.strip_prefix('"') {
                (after_qt.find('"').map(|end| &after_qt[..end]), true)
            } else {
                (None, false)
            };

            if let Some(header_raw) = extracted {
                let header_clean = header_raw.trim().replace('\\', "/");
                if !header_clean.is_empty() && !Self::is_builtin_core_header(&header_clean) {
                    let key = header_clean.to_ascii_lowercase();
                    if let Some(&idx) = seen_idx.get(&key) {
                        if !is_quoted {
                            directives[idx].is_quoted = false;
                        }
                    } else {
                        seen_idx.insert(key, directives.len());
                        directives.push(IncludeDirective {
                            header: header_clean,
                            is_quoted,
                        });
                    }
                }
            }
        }
        directives
    }

    /// Extracts all non-builtin `#include` headers from C++/Arduino code,
    /// ignoring line comments, block comments, and duplicates.
    pub fn extract_include_headers(code: &str) -> Vec<String> {
        Self::extract_include_directives(code)
            .into_iter()
            .map(|d| d.header)
            .collect()
    }

    pub(crate) fn resolve_header_with_index(
        header_clean: &str,
        index: Option<&RegistryIndex>,
    ) -> HeaderResolution {
        let normalized = header_clean.trim().replace('\\', "/");
        let lower = normalized.to_ascii_lowercase();

        if let Some((lib_name, desc)) = lookup_curated_header(&lower) {
            return HeaderResolution {
                suggested_library: lib_name.to_string(),
                description: desc,
                resolved_in_registry: true,
            };
        }

        let base = Path::new(&normalized)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&normalized);
        let stem = strip_header_ext(base);

        if let Some(idx) = index {
            if let Some(canonical) = idx.resolve_exact_or_token(stem) {
                return HeaderResolution {
                    suggested_library: canonical.to_string(),
                    description: "Arduino Library Manager package",
                    resolved_in_registry: true,
                };
            }
            if let Some(canonical) = idx.resolve_by_include(&normalized) {
                return HeaderResolution {
                    suggested_library: canonical.to_string(),
                    description: "Arduino Library Manager package",
                    resolved_in_registry: true,
                };
            }
        }

        HeaderResolution {
            suggested_library: stem.to_string(),
            description: "Arduino third-party library",
            resolved_in_registry: false,
        }
    }

    /// Strips `#include`, angle brackets, and quotes, normalizing path separators.
    pub(crate) fn normalize_library_lookup_input(input: &str) -> Option<String> {
        let mut clean = input.trim();
        if clean.is_empty() {
            return None;
        }
        if let Some(after_inc) = clean.strip_prefix("#include") {
            clean = after_inc.trim();
        }
        clean = clean
            .trim_start_matches('<')
            .trim_end_matches('>')
            .trim_matches('"')
            .trim();
        if clean.is_empty() {
            return None;
        }
        Some(clean.replace('\\', "/"))
    }

    pub(crate) fn lookup_curated_library_name(lower: &str) -> Option<&'static str> {
        if let Some((lib_name, _)) = lookup_curated_header(lower) {
            return Some(lib_name);
        }
        if !is_header_filename(lower) {
            for ext in [".h", ".hpp"] {
                let candidate = format!("{}{}", lower, ext);
                if let Some((lib_name, _)) = lookup_curated_header(&candidate) {
                    return Some(lib_name);
                }
            }
        }
        None
    }

    /// Resolves any user input (library name, alias, or header like `TinyGPS++.h` / `TinyGPS++`)
    /// to its canonical Arduino Library Manager package name when known.
    pub fn resolve_library_name_for_install(input: &str) -> Option<String> {
        let roots = resolve_arduino_data_dirs();
        let cache_dir = resolve_app_config_dir().join("cache");
        let index = load_registry_index_from_roots_with_cache(&roots, Some(&cache_dir));
        Self::resolve_library_name_with_index(input, index.as_deref())
    }

    pub(crate) fn resolve_library_name_with_index(
        input: &str,
        index: Option<&RegistryIndex>,
    ) -> Option<String> {
        let normalized = Self::normalize_library_lookup_input(input)?;
        let lower = normalized.to_ascii_lowercase();

        // 1. If input is already an exact library name in registry, keep canonical casing!
        if let Some(idx) = index {
            if let Some(&pos) = idx.exact_lower.get(&lower) {
                return Some(idx.names[pos].clone());
            }
        }

        // 2. Check curated header map directly or with `.h` / `.hpp` appended (e.g. "TinyGPS++" -> "tinygps++.h" -> "TinyGPSPlus")
        if let Some(lib_name) = Self::lookup_curated_library_name(&lower) {
            return Some(lib_name.to_string());
        }

        // 3. Check normalized token & providesIncludes in registry index
        if let Some(idx) = index {
            let stem = strip_header_ext(
                Path::new(&normalized)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&normalized),
            );
            if let Some(canonical) = idx.resolve_exact_or_token(stem) {
                return Some(canonical.to_string());
            }
            if is_header_filename(&lower) {
                if let Some(canonical) = idx.resolve_by_include(&normalized) {
                    return Some(canonical.to_string());
                }
            } else {
                for ext in [".h", ".hpp"] {
                    let candidate = format!("{}{}", normalized, ext);
                    if let Some(canonical) = idx.resolve_by_include(&candidate) {
                        return Some(canonical.to_string());
                    }
                }
            }
        }

        None
    }

    pub fn map_header_to_library_with_resolution(header_clean: &str) -> HeaderResolution {
        let roots = resolve_arduino_data_dirs();
        let cache_dir = resolve_app_config_dir().join("cache");
        let index = load_registry_index_from_roots_with_cache(&roots, Some(&cache_dir));
        Self::resolve_header_with_index(header_clean, index.as_deref())
    }
}
