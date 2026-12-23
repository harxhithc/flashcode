use super::super::{ArduinoLibrary, CatalogEntry};
use crate::engine::dependencies::{is_popular_library_name, normalize_token};

fn str_field(val: &serde_json::Value, key: &str) -> String {
    val.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

fn opt_str_field(val: &serde_json::Value, key: &str) -> Option<String> {
    val.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn str_array_field(val: &serde_json::Value, key: &str) -> Vec<String> {
    val.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(ToString::to_string))
                .collect()
        })
        .unwrap_or_default()
}

pub fn to_catalog_entry(item: ArduinoLibrary) -> CatalogEntry {
    to_catalog_entry_with_includes(item, Vec::new())
}

pub(super) fn to_catalog_entry_with_includes(
    item: ArduinoLibrary,
    provides_includes: Vec<String>,
) -> CatalogEntry {
    let name_lower = item.name.to_lowercase();
    let token_lower = normalize_token(&item.name);
    let author_lower = item.author.to_lowercase();
    let sentence_lower = item.sentence.to_lowercase();
    let category_lower = item.category.to_lowercase();
    let provides_includes_lower = provides_includes
        .into_iter()
        .map(|s| s.trim().replace('\\', "/").to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let popular_rank = u8::from(!is_popular_library_name(&name_lower));
    CatalogEntry {
        item,
        name_lower,
        token_lower,
        author_lower,
        sentence_lower,
        category_lower,
        provides_includes_lower,
        popular_rank,
    }
}

/// Parses `arduino-cli lib list --format json` output into detailed `ArduinoLibrary` records.
pub fn parse_installed_libraries_json(json_str: &str) -> Vec<ArduinoLibrary> {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(json_str) else {
        return Vec::new();
    };
    let Some(arr) = parsed.get("installed_libraries").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|entry| {
            let lib = entry.get("library")?;
            let name = opt_str_field(lib, "name")?;
            let version = str_field(lib, "version");
            let available = if version.is_empty() {
                Vec::new()
            } else {
                vec![version.clone()]
            };
            Some(ArduinoLibrary {
                name,
                author: str_field(lib, "author"),
                maintainer: opt_str_field(lib, "maintainer"),
                sentence: str_field(lib, "sentence"),
                paragraph: opt_str_field(lib, "paragraph"),
                website: opt_str_field(lib, "website"),
                category: opt_str_field(lib, "category").unwrap_or_else(|| "Uncategorized".into()),
                latest_version: version.clone(),
                available_versions: available,
                is_installed: true,
                has_update: Some(false),
                installed_version: (!version.is_empty()).then_some(version),
                install_dir: opt_str_field(lib, "install_dir"),
            })
        })
        .collect()
}

/// Parses `arduino-cli lib search --omit-releases-details --format json` output into `CatalogEntry`
/// records including `latest.provides_includes` for header-aware search.
pub(crate) fn parse_catalog_entries_json(json_str: &str) -> Vec<CatalogEntry> {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(json_str) else {
        return Vec::new();
    };
    let Some(arr) = parsed.get("libraries").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|entry| {
            let name = opt_str_field(entry, "name")?;
            let latest = entry.get("latest").unwrap_or(&serde_json::Value::Null);
            let latest_version = opt_str_field(latest, "version").unwrap_or_default();

            let mut versions = str_array_field(entry, "available_versions");
            versions.reverse();
            if !latest_version.is_empty() && !versions.contains(&latest_version) {
                versions.insert(0, latest_version.clone());
            }

            let provides_includes = str_array_field(latest, "provides_includes");

            let item = ArduinoLibrary {
                name,
                author: str_field(latest, "author"),
                maintainer: opt_str_field(latest, "maintainer"),
                sentence: str_field(latest, "sentence"),
                paragraph: opt_str_field(latest, "paragraph"),
                website: opt_str_field(latest, "website"),
                category: opt_str_field(latest, "category")
                    .unwrap_or_else(|| "Uncategorized".into()),
                latest_version,
                available_versions: versions,
                is_installed: false,
                has_update: Some(false),
                installed_version: None,
                install_dir: None,
            };
            Some(to_catalog_entry_with_includes(item, provides_includes))
        })
        .collect()
}

/// Parses `arduino-cli lib search --omit-releases-details --format json` output.
pub fn parse_catalog_libraries_json(json_str: &str) -> Vec<ArduinoLibrary> {
    parse_catalog_entries_json(json_str)
        .into_iter()
        .map(|e| e.item)
        .collect()
}
