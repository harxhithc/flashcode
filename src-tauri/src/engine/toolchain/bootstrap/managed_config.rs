use super::DEFAULT_BOARD_URLS;
use crate::engine::platform::{
    managed_arduino_config_path, resolve_arduino_data_dirs, resolve_home_dir,
};
use std::fs;
use std::path::{Path, PathBuf};

fn yaml_quote(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\'', "''");
    format!("'{}'", s)
}

pub(crate) fn parse_existing_additional_urls(yaml_content: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut in_urls = false;
    for raw_line in yaml_content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(after_key) = trimmed.strip_prefix("additional_urls:") {
            in_urls = after_key.trim().is_empty();
            continue;
        }
        if in_urls {
            if let Some(rest) = trimmed.strip_prefix("- ") {
                let cleaned = rest.trim().trim_matches('\'').trim_matches('"').to_string();
                if !cleaned.is_empty() && !urls.contains(&cleaned) {
                    urls.push(cleaned);
                }
            } else {
                in_urls = false;
            }
        }
    }
    urls
}

fn collect_legacy_board_urls(data_dir: &Path) -> Vec<String> {
    let legacy_cfg = data_dir.join("arduino-cli.yaml");
    if let Ok(raw) = fs::read_to_string(legacy_cfg) {
        return parse_existing_additional_urls(&raw);
    }
    Vec::new()
}

pub(super) fn build_managed_yaml(data_dir: &Path, user_dir: &Path, urls: &[String]) -> String {
    let downloads_dir = data_dir.join("staging");
    let mut out = String::new();
    out.push_str("board_manager:\n");
    out.push_str("  additional_urls:\n");
    for u in urls {
        out.push_str(&format!("    - {}\n", u));
    }
    out.push_str("directories:\n");
    out.push_str(&format!("  data: {}\n", yaml_quote(data_dir)));
    out.push_str(&format!("  downloads: {}\n", yaml_quote(&downloads_dir)));
    out.push_str(&format!("  user: {}\n", yaml_quote(user_dir)));
    out.push_str("library:\n");
    out.push_str("  enable_unsafe_install: true\n");
    out.push_str("network:\n");
    out.push_str("  connection_timeout: 180s\n");
    out
}

/// Ensures FlashCode's managed `arduino-cli.yaml` exists and seeds popular board URLs once.
pub fn ensure_managed_arduino_config() -> Result<PathBuf, String> {
    let cfg_path = managed_arduino_config_path();
    if let Some(parent) = cfg_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create FlashCode config directory: {}", e))?;
    }

    let marker_path = cfg_path
        .parent()
        .map(|p| p.join(".board-urls-v1"))
        .unwrap_or_else(|| PathBuf::from(".board-urls-v1"));

    if cfg_path.is_file() && marker_path.is_file() {
        return Ok(cfg_path);
    }

    let data_dir = resolve_arduino_data_dirs()
        .into_iter()
        .next()
        .unwrap_or_else(|| PathBuf::from(resolve_home_dir()).join(".arduino15"));
    let user_dir = crate::engine::platform_fs::resolve_sketchbook_dir();
    let _ = fs::create_dir_all(&data_dir);
    let _ = fs::create_dir_all(user_dir.join("libraries"));

    let mut urls = if cfg_path.is_file() {
        fs::read_to_string(&cfg_path)
            .map(|c| parse_existing_additional_urls(&c))
            .unwrap_or_default()
    } else {
        collect_legacy_board_urls(&data_dir)
    };

    for default_url in DEFAULT_BOARD_URLS {
        if !urls.iter().any(|u| u == default_url) {
            urls.push((*default_url).to_string());
        }
    }

    let yaml = build_managed_yaml(&data_dir, &user_dir, &urls);
    fs::write(&cfg_path, yaml)
        .map_err(|e| format!("Failed to write managed arduino-cli.yaml: {}", e))?;
    let _ = fs::write(&marker_path, "v1\n");
    Ok(cfg_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_managed_yaml_quotes_unicode_spaces_and_apostrophes() {
        let data = Path::new(r"C:\Users\José O'Brien\AppData\Local\Arduino15");
        let user = Path::new(r"C:\Users\José O'Brien\OneDrive\Documents\Arduino");
        let yaml = build_managed_yaml(data, user, &["https://example.com/idx.json".to_string()]);
        assert!(yaml.contains(r"data: 'C:\Users\José O''Brien\AppData\Local\Arduino15'"));
        assert!(yaml.contains(r"user: 'C:\Users\José O''Brien\OneDrive\Documents\Arduino'"));
    }
}
