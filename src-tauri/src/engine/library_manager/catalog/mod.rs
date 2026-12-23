mod disk_cache;
mod index_entries;
mod installed;
mod parsers;
mod query;
mod state;

pub(crate) use disk_cache::rebuild_index_caches_locked;
#[cfg(test)]
pub(crate) use disk_cache::{
    index_parse_count_for, lib_catalog_cache_path, load_catalog_entries_from_path,
};
#[cfg(test)]
pub(crate) use index_entries::parse_library_index_entries_json;
pub(crate) use installed::has_library_index;
#[cfg(test)]
pub(crate) use parsers::parse_catalog_entries_json;
pub use parsers::{parse_catalog_libraries_json, parse_installed_libraries_json, to_catalog_entry};
pub(crate) use query::compare_versions;
#[cfg(test)]
pub(crate) use query::is_newer_version;
pub use query::{filter_and_merge_libraries, query_indexed_paginated, LibraryQuery};
pub(crate) use state::fetch_cli_search_entries;
pub use state::{get_installed_libraries, prewarm_catalog, search_libraries};
