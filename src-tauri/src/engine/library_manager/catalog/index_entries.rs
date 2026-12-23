use super::super::{ArduinoLibrary, CatalogEntry};
use super::parsers::to_catalog_entry_with_includes;
use super::query::compare_versions;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Deserialize)]
pub(super) struct DiskLibraryIndexFile {
    #[serde(default)]
    pub(super) libraries: Vec<DiskLibraryIndexRelease>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiskLibraryIndexRelease {
    pub(super) name: String,
    #[serde(default)]
    pub(super) version: String,
    #[serde(default)]
    pub(super) author: String,
    #[serde(default)]
    pub(super) maintainer: Option<String>,
    #[serde(default)]
    pub(super) sentence: String,
    #[serde(default)]
    pub(super) paragraph: Option<String>,
    #[serde(default)]
    pub(super) website: Option<String>,
    #[serde(default)]
    pub(super) category: Option<String>,
    #[serde(default)]
    pub(super) provides_includes: Option<Vec<String>>,
}

pub(super) fn build_catalog_entries_from_index(parsed: DiskLibraryIndexFile) -> Vec<CatalogEntry> {
    if parsed.libraries.is_empty() {
        return Vec::new();
    }

    struct GroupedLib {
        releases: Vec<DiskLibraryIndexRelease>,
        provides_includes: Vec<String>,
        seen_includes: HashSet<String>,
    }

    let mut by_name: HashMap<String, GroupedLib> = HashMap::new();
    let mut order: Vec<String> = Vec::new();

    for rel in parsed.libraries {
        let clean_name = rel.name.trim();
        if clean_name.is_empty() {
            continue;
        }
        let key = clean_name.to_ascii_lowercase();
        let entry = by_name.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            GroupedLib {
                releases: Vec::new(),
                provides_includes: Vec::new(),
                seen_includes: HashSet::new(),
            }
        });

        if let Some(incs) = &rel.provides_includes {
            for inc in incs {
                let norm = inc.trim().replace('\\', "/");
                if !norm.is_empty() && entry.seen_includes.insert(norm.to_ascii_lowercase()) {
                    entry.provides_includes.push(norm);
                }
            }
        }
        entry.releases.push(rel);
    }

    order
        .into_iter()
        .filter_map(|key| {
            let mut grouped = by_name.remove(&key)?;
            grouped
                .releases
                .sort_by(|a, b| compare_versions(&b.version, &a.version));

            let latest = grouped.releases.first()?;
            let mut versions: Vec<String> = Vec::with_capacity(grouped.releases.len());
            let mut seen_ver: HashSet<String> = HashSet::new();
            for rel in &grouped.releases {
                let v = rel.version.trim();
                if !v.is_empty() && seen_ver.insert(v.to_string()) {
                    versions.push(v.to_string());
                }
            }

            let category = latest
                .category
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Uncategorized")
                .to_string();

            let item = ArduinoLibrary {
                name: latest.name.trim().to_string(),
                author: latest.author.trim().to_string(),
                maintainer: latest
                    .maintainer
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string),
                sentence: latest.sentence.trim().to_string(),
                paragraph: latest
                    .paragraph
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string),
                website: latest
                    .website
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string),
                category,
                latest_version: latest.version.trim().to_string(),
                available_versions: versions,
                is_installed: false,
                has_update: Some(false),
                installed_version: None,
                install_dir: None,
            };
            Some(to_catalog_entry_with_includes(
                item,
                grouped.provides_includes,
            ))
        })
        .collect()
}

#[cfg(test)]
pub(crate) fn parse_library_index_entries_json(raw: &str) -> Vec<CatalogEntry> {
    let Ok(parsed) = serde_json::from_str::<DiskLibraryIndexFile>(raw) else {
        return Vec::new();
    };
    build_catalog_entries_from_index(parsed)
}
