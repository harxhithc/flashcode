use super::super::header_scan::{
    collect_headers_under_libraries_dir, collect_installed_core_headers,
    collect_sketch_local_headers,
};
use super::super::registry_index::load_registry_index_from_roots_with_cache;
use super::super::unopened_sources::collect_unopened_sketch_sources;
use super::super::{
    normalize_token, strip_header_ext, DependencyEngine, IncludeDirective, InstalledLibrary,
    MissingLibrary,
};
use super::resolve_user_libraries_dirs;
use crate::engine::platform::{resolve_app_config_dir, resolve_arduino_data_dirs};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

impl DependencyEngine {
    /// Scans multiple sketch source buffers with explicit library & core package roots.
    pub fn scan_missing_multi_with_roots(
        codes: &[&str],
        local_files: &[String],
        installed_libs: &[InstalledLibrary],
        user_libraries_dirs: &[PathBuf],
        arduino15_roots: &[PathBuf],
        sketch_dir: Option<&Path>,
    ) -> Vec<MissingLibrary> {
        Self::scan_missing_multi_impl(
            codes,
            local_files,
            installed_libs,
            user_libraries_dirs,
            arduino15_roots,
            sketch_dir,
            None,
        )
    }

    fn scan_missing_multi_impl(
        codes: &[&str],
        local_files: &[String],
        installed_libs: &[InstalledLibrary],
        user_libraries_dirs: &[PathBuf],
        arduino15_roots: &[PathBuf],
        sketch_dir: Option<&Path>,
        cache_dir: Option<&Path>,
    ) -> Vec<MissingLibrary> {
        let mut open_names: HashSet<String> = HashSet::new();
        for p in local_files {
            let norm = p.trim().replace('\\', "/").to_ascii_lowercase();
            if !norm.is_empty() {
                open_names.insert(norm.clone());
                if let Some(base) = Path::new(&norm).file_name().and_then(|n| n.to_str()) {
                    open_names.insert(base.to_string());
                }
            }
        }

        let disk_sources = sketch_dir
            .map(|dir| collect_unopened_sketch_sources(dir, &open_names))
            .unwrap_or_default();

        let mut directives: Vec<IncludeDirective> = Vec::new();
        let mut seen_idx: HashMap<String, usize> = HashMap::new();
        for code in codes
            .iter()
            .copied()
            .chain(disk_sources.iter().map(String::as_str))
        {
            for d in Self::extract_include_directives(code) {
                let key = d.header.to_ascii_lowercase();
                if let Some(&idx) = seen_idx.get(&key) {
                    if !d.is_quoted {
                        directives[idx].is_quoted = false;
                    }
                } else {
                    seen_idx.insert(key, directives.len());
                    directives.push(d);
                }
            }
        }

        if directives.is_empty() {
            return Vec::new();
        }

        let installed_tokens: HashSet<String> = installed_libs
            .iter()
            .map(|l| normalize_token(&l.name))
            .collect();

        let mut satisfied_headers = HashSet::new();
        for dir in user_libraries_dirs {
            collect_headers_under_libraries_dir(dir, &mut satisfied_headers);
        }
        collect_installed_core_headers(arduino15_roots, &mut satisfied_headers);

        let mut local_names = open_names;
        if let Some(dir) = sketch_dir {
            if dir.is_dir() {
                collect_sketch_local_headers(dir, &mut local_names);
            }
        }

        let registry_index = load_registry_index_from_roots_with_cache(arduino15_roots, cache_dir);
        let mut missing = Vec::new();

        for directive in directives {
            let header_lower = directive.header.to_ascii_lowercase();
            let header_basename = Path::new(&header_lower)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&header_lower);

            if local_names.contains(&header_lower)
                || local_names.contains(header_basename)
                || satisfied_headers.contains(&header_lower)
                || satisfied_headers.contains(header_basename)
            {
                continue;
            }

            let resolved =
                Self::resolve_header_with_index(&directive.header, registry_index.as_deref());
            let stem = strip_header_ext(header_basename);

            if installed_tokens.contains(&normalize_token(&resolved.suggested_library))
                || installed_tokens.contains(&normalize_token(stem))
            {
                continue;
            }

            // Quoted local includes (#include "pins.h") that do not map to any known library
            // are project headers, not missing Arduino Library Manager packages.
            if directive.is_quoted && !resolved.resolved_in_registry {
                continue;
            }

            let auto_installable =
                resolved.resolved_in_registry || (!directive.is_quoted && registry_index.is_none());

            missing.push(MissingLibrary {
                header: directive.header,
                suggested_library: resolved.suggested_library,
                description: resolved.description.to_string(),
                auto_installable,
            });
        }

        missing
    }

    /// Scans `code` with explicit user library & core package roots so core-bundled
    /// platform headers and already-installed external headers are never misflagged.
    pub fn scan_missing_with_roots(
        code: &str,
        local_files: &[String],
        installed_libs: &[InstalledLibrary],
        user_libraries_dirs: &[PathBuf],
        arduino15_roots: &[PathBuf],
    ) -> Vec<MissingLibrary> {
        Self::scan_missing_multi_with_roots(
            &[code],
            local_files,
            installed_libs,
            user_libraries_dirs,
            arduino15_roots,
            None,
        )
    }

    pub fn scan_missing_sketch(
        codes: &[String],
        local_files: &[String],
        sketch_dir: Option<&str>,
    ) -> Vec<MissingLibrary> {
        let code_refs: Vec<&str> = codes.iter().map(String::as_str).collect();
        let sketch_path = sketch_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        if sketch_path.is_none()
            && code_refs
                .iter()
                .all(|c| Self::extract_include_directives(c).is_empty())
        {
            return Vec::new();
        }
        let installed = Self::list_installed();
        let user_libs_dirs = resolve_user_libraries_dirs();
        let core_roots = resolve_arduino_data_dirs();
        let cache_dir = resolve_app_config_dir().join("cache");
        Self::scan_missing_multi_impl(
            &code_refs,
            local_files,
            &installed,
            &user_libs_dirs,
            &core_roots,
            sketch_path.as_deref(),
            Some(&cache_dir),
        )
    }
}
