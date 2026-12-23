use super::types::BoardCoreInfo;
use std::collections::BTreeMap;

pub(crate) fn strip_ansi_simple(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for next_c in chars.by_ref() {
                    if ('@'..='~').contains(&next_c) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

pub(crate) fn parse_cli_percentage(line: &str) -> Option<u8> {
    for token in line.split_whitespace() {
        if let Some(num_str) = token.strip_suffix('%') {
            if let Ok(val) = num_str.parse::<f32>() {
                if val.is_finite() && (0.0..=100.0).contains(&val) {
                    let mapped = (20.0 + val * 0.75).round().clamp(20.0, 95.0) as u8;
                    return Some(mapped);
                }
            }
        }
    }
    None
}

fn extract_platform_array(val: &serde_json::Value) -> Vec<&serde_json::Value> {
    if let Some(arr) = val.get("platforms").and_then(|v| v.as_array()) {
        return arr.iter().collect();
    }
    if let Some(arr) = val.as_array() {
        return arr.iter().collect();
    }
    Vec::new()
}

/// Parses `arduino-cli core search --format json` catalog entries without baking in
/// installation state so cached results stay accurate across core install/uninstall.
pub(super) fn parse_search_cores_json(search_json: &str) -> Vec<BoardCoreInfo> {
    let Ok(search_val) = serde_json::from_str::<serde_json::Value>(search_json) else {
        return Vec::new();
    };
    let mut cores = Vec::new();
    for item in extract_platform_array(&search_val) {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let latest_version = item
            .get("latest_version")
            .or_else(|| item.get("latest"))
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .or_else(|| {
                item.get("releases")
                    .and_then(|r| r.as_object())
                    .and_then(|map| map.keys().next_back().cloned())
            });
        let release_meta = latest_version
            .as_deref()
            .and_then(|ver| item.get("releases").and_then(|r| r.get(ver)));
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| {
                release_meta
                    .and_then(|m| m.get("name"))
                    .and_then(|v| v.as_str())
            })
            .unwrap_or(id)
            .to_string();
        let maintainer = item
            .get("maintainer")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);

        cores.push(BoardCoreInfo {
            id: id.to_string(),
            name,
            installed_version: None,
            latest_version,
            is_installed: false,
            maintainer,
        });
    }
    cores
}

/// Merges cached installed `BoardCoreInfo` entries with parsed `core search` catalog records.
pub(super) fn merge_installed_and_search_cores_info(
    installed: &[BoardCoreInfo],
    search_cores: &[BoardCoreInfo],
) -> Vec<BoardCoreInfo> {
    let mut by_id: BTreeMap<String, BoardCoreInfo> = BTreeMap::new();
    for item in search_cores {
        by_id.insert(item.id.clone(), item.clone());
    }

    for inst in installed {
        by_id
            .entry(inst.id.clone())
            .and_modify(|entry| {
                entry.is_installed = true;
                if inst.installed_version.is_some() {
                    entry.installed_version = inst.installed_version.clone();
                }
                if entry.latest_version.is_none() {
                    entry.latest_version = inst.latest_version.clone();
                }
                if entry.name == entry.id && inst.name != inst.id {
                    entry.name = inst.name.clone();
                }
                if entry.maintainer.is_none() {
                    entry.maintainer = inst.maintainer.clone();
                }
            })
            .or_insert_with(|| inst.clone());
    }

    by_id.into_values().collect()
}

/// Merges `arduino-cli core list --format json` and `arduino-cli core search --format json` outputs.
pub fn parse_core_list_and_search_json(
    installed_json: &str,
    search_json: &str,
) -> Vec<BoardCoreInfo> {
    let mut installed = Vec::new();
    if let Ok(inst_val) = serde_json::from_str::<serde_json::Value>(installed_json) {
        for item in extract_platform_array(&inst_val) {
            let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::trim) else {
                continue;
            };
            if id.is_empty() {
                continue;
            }
            let installed_ver = item
                .get("installed_version")
                .or_else(|| item.get("installed"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(ToString::to_string);
            let latest_ver = item
                .get("latest_version")
                .or_else(|| item.get("latest"))
                .and_then(|v| v.as_str())
                .map(ToString::to_string);
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(id)
                .to_string();
            let maintainer = item
                .get("maintainer")
                .and_then(|v| v.as_str())
                .map(ToString::to_string);
            installed.push(BoardCoreInfo {
                id: id.to_string(),
                name,
                installed_version: installed_ver,
                latest_version: latest_ver,
                is_installed: true,
                maintainer,
            });
        }
    }
    let search = parse_search_cores_json(search_json);
    merge_installed_and_search_cores_info(&installed, &search)
}

#[cfg(test)]
mod tests {
    use super::{parse_cli_percentage, parse_core_list_and_search_json, strip_ansi_simple};

    #[test]
    fn parses_and_merges_board_core_list_and_search_json() {
        let installed = r#"{"platforms":[{"id":"arduino:avr","installed_version":"1.8.6","latest_version":"1.8.6","name":"Arduino AVR Boards","maintainer":"Arduino"}]}"#;
        let search = r#"{"platforms":[{"id":"arduino:avr","latest_version":"1.8.6","name":"Arduino AVR Boards"},{"id":"esp32:esp32","latest_version":"3.0.7","name":"esp32","maintainer":"Espressif Systems"}]}"#;
        let cores = parse_core_list_and_search_json(installed, search);
        assert_eq!(cores.len(), 2);
        let avr = cores.iter().find(|c| c.id == "arduino:avr").unwrap();
        assert!(avr.is_installed);
        assert_eq!(avr.installed_version.as_deref(), Some("1.8.6"));
        let esp = cores.iter().find(|c| c.id == "esp32:esp32").unwrap();
        assert!(!esp.is_installed);
        assert_eq!(esp.latest_version.as_deref(), Some("3.0.7"));
    }

    #[test]
    fn strip_ansi_and_parse_cli_percentage_handle_boundaries() {
        assert_eq!(
            strip_ansi_simple("\x1b[32mDownloading 50.0%\x1b[0m"),
            "Downloading 50.0%"
        );
        assert_eq!(parse_cli_percentage("0%"), Some(20));
        assert_eq!(parse_cli_percentage("50%"), Some(58));
        assert_eq!(parse_cli_percentage("100%"), Some(95));
        assert_eq!(parse_cli_percentage("101%"), None);
        assert_eq!(parse_cli_percentage("-5%"), None);
        assert_eq!(parse_cli_percentage("no percentage here"), None);
    }
}
