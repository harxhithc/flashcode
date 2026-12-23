#[path = "data/core_headers.rs"]
mod core_headers;
#[path = "data/curated_headers.rs"]
mod curated_headers;
mod engine;
mod header_scan;
mod registry_index;
mod unopened_sources;

#[cfg(test)]
mod tests;

pub(crate) use engine::{resolve_user_libraries_dirs, InstalledDirsFingerprint};
#[cfg(test)]
use registry_index::load_registry_index_from_roots;
#[cfg(test)]
pub(crate) use registry_index::{
    evict_registry_mem_cache, load_registry_index_from_roots_with_cache,
};
pub(crate) use registry_index::{
    is_popular_library_name, registry_index_cache_path, store_registry_index_in_mem,
    LibraryIndexFileMeta, RegistryIndex, RegistryIndexDiskEntry, RegistryIndexDiskFile,
    INDEX_REBUILD_LOCK,
};
use serde::{Deserialize, Serialize};

pub struct DependencyEngine;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissingLibrary {
    pub header: String,
    pub suggested_library: String,
    pub description: String,
    #[serde(default = "default_auto_installable")]
    pub auto_installable: bool,
}

fn default_auto_installable() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledLibrary {
    pub name: String,
    pub version: String,
    pub location: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderResolution {
    pub suggested_library: String,
    pub description: &'static str,
    pub resolved_in_registry: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct IncludeDirective {
    pub(super) header: String,
    pub(super) is_quoted: bool,
}

pub(crate) fn normalize_token(input: &str) -> String {
    let replaced = input.replace("++", "plus");
    replaced
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(crate) fn strip_header_ext(input: &str) -> &str {
    let trimmed = input.trim();
    for ext in [".hpp", ".hxx", ".hh", ".h"] {
        if trimmed.len() > ext.len()
            && trimmed[trimmed.len() - ext.len()..].eq_ignore_ascii_case(ext)
        {
            return &trimmed[..trimmed.len() - ext.len()];
        }
    }
    trimmed
}
