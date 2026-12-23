mod lexer;
mod rules;

use crate::engine::board_db::rules_for_fqbn;
use crate::engine::paths::collect_sketch_sources;
use lexer::{extract_constants, scan_source_content, strip_comments_preserving_lines};
use rules::evaluate_diagnostics;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;

const MAX_SCAN_DEPTH: usize = 4;
const MAX_SCAN_FILE_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSourceOverlay {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinUsageRef {
    pub pin: u16,
    pub label: String,
    pub operation: String,
    pub file: String,
    pub line: usize,
    pub symbol: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinDiagnostic {
    pub pin: u16,
    pub severity: String, // "conflict" | "warning"
    pub title: String,
    pub message: String,
    pub file: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinScanReport {
    pub fqbn: String,
    pub board_family: String,
    pub usages: Vec<PinUsageRef>,
    pub diagnostics: Vec<PinDiagnostic>,
    pub conflict_count: usize,
    pub warning_count: usize,
}

pub fn scan_sketch_pins_from_sources(sources: &[(String, String)], fqbn: &str) -> PinScanReport {
    let rules = rules_for_fqbn(fqbn);
    let cleaned: Vec<(String, String)> = sources
        .iter()
        .map(|(rel, content)| (rel.clone(), strip_comments_preserving_lines(content)))
        .collect();

    let mut constants = HashMap::new();
    for (_, clean_src) in &cleaned {
        extract_constants(clean_src, &rules, &mut constants);
    }

    let mut usages = Vec::new();
    for (rel, clean_src) in &cleaned {
        scan_source_content(rel, clean_src, &constants, &rules, &mut usages);
    }

    let diagnostics = evaluate_diagnostics(&usages, &rules);
    let conflict_count = diagnostics
        .iter()
        .filter(|d| d.severity == "conflict")
        .count();
    let warning_count = diagnostics
        .iter()
        .filter(|d| d.severity == "warning")
        .count();

    PinScanReport {
        fqbn: fqbn.to_string(),
        board_family: rules.family.to_string(),
        usages,
        diagnostics,
        conflict_count,
        warning_count,
    }
}

fn empty_pin_scan_report(fqbn: &str) -> PinScanReport {
    PinScanReport {
        fqbn: fqbn.to_string(),
        board_family: rules_for_fqbn(fqbn).family.to_string(),
        usages: Vec::new(),
        diagnostics: Vec::new(),
        conflict_count: 0,
        warning_count: 0,
    }
}

pub fn scan_sketch_pins_with_overlays(
    sketch_dir: Option<&str>,
    fqbn: &str,
    overlays: &[LiveSourceOverlay],
) -> Result<PinScanReport, String> {
    let trimmed = sketch_dir.map(str::trim).unwrap_or("");
    let mut source_map: BTreeMap<String, String> = BTreeMap::new();

    if !trimmed.is_empty() {
        let root = fs::canonicalize(trimmed)
            .map_err(|e| format!("Invalid sketch directory '{}': {}", trimmed, e))?;
        if !root.is_dir() {
            return Err("Active sketch path is not a directory.".to_string());
        }

        let files = collect_sketch_sources(&root, MAX_SCAN_DEPTH);
        for (abs_path, rel) in files {
            if let Ok(meta) = fs::metadata(&abs_path) {
                if meta.len() > MAX_SCAN_FILE_BYTES {
                    continue;
                }
            }
            if let Ok(content) = fs::read_to_string(&abs_path) {
                source_map.insert(rel.replace('\\', "/"), content);
            }
        }
    }

    for overlay in overlays {
        let norm = overlay.name.trim().replace('\\', "/");
        let norm_clean = norm.strip_prefix("./").unwrap_or(&norm);
        if norm_clean.is_empty() {
            continue;
        }
        if let Some(existing_key) = source_map
            .keys()
            .find(|k| {
                *k == norm_clean
                    || (!norm_clean.contains('/') && k.rsplit('/').next() == Some(norm_clean))
            })
            .cloned()
        {
            source_map.insert(existing_key, overlay.content.clone());
        } else {
            source_map.insert(norm_clean.to_string(), overlay.content.clone());
        }
    }

    if source_map.is_empty() {
        return Ok(empty_pin_scan_report(fqbn));
    }

    let sources: Vec<(String, String)> = source_map.into_iter().collect();
    Ok(scan_sketch_pins_from_sources(&sources, fqbn))
}

pub fn scan_sketch_pins(sketch_dir: &str, fqbn: &str) -> Result<PinScanReport, String> {
    scan_sketch_pins_with_overlays(Some(sketch_dir), fqbn, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_esp32_input_only_and_flash_pin_conflicts() {
        let code = "\
#define RELAY_PIN 6
const int STATUS_LED = 2;

void setup() {
  pinMode(34, OUTPUT);
  pinMode(RELAY_PIN, OUTPUT);
  pinMode(STATUS_LED, OUTPUT);
}
";
        let report = scan_sketch_pins_from_sources(
            &[("main.ino".to_string(), code.to_string())],
            "esp32:esp32:esp32",
        );
        assert_eq!(report.usages.len(), 3);
        assert!(report
            .diagnostics
            .iter()
            .any(|d| d.pin == 34 && d.severity == "conflict" && d.title == "Input-Only Pin"));
        assert!(report.diagnostics.iter().any(|d| d.pin == 6
            && d.severity == "conflict"
            && d.title == "Internal SPI Flash Pin"));
        assert!(report
            .diagnostics
            .iter()
            .any(|d| d.pin == 2 && d.severity == "warning" && d.title == "Boot Strapping Pin"));
    }

    #[test]
    fn detects_wire_begin_and_duplicate_peripheral_conflict() {
        let code = "\
void setup() {
  Wire.begin(21, 22);
  pinMode(21, OUTPUT);
}
";
        let report = scan_sketch_pins_from_sources(
            &[("sensor.ino".to_string(), code.to_string())],
            "esp32:esp32:esp32",
        );
        assert_eq!(report.usages.len(), 3);
        assert!(report.diagnostics.iter().any(|d| d.pin == 21
            && d.severity == "conflict"
            && d.title == "Pin Peripheral Conflict"));
    }

    #[test]
    fn pin_mode_input_is_compatible_with_adc_and_digital_read() {
        let code = "\
void setup() {
  pinMode(A0, INPUT);
  pinMode(A1, INPUT_PULLUP);
  pinMode(2, OUTPUT);
}
void loop() {
  int sensor = analogRead(A0);
  int other = analogRead(A1);
  int digital = digitalRead(A0);
}
";
        let report = scan_sketch_pins_from_sources(
            &[("main.ino".to_string(), code.to_string())],
            "arduino:avr:uno",
        );
        assert_eq!(
            report.conflict_count, 0,
            "diagnostics: {:?}",
            report.diagnostics
        );
        assert!(report
            .usages
            .iter()
            .any(|u| u.pin == 14 && u.operation == "INPUT"));
        assert!(report
            .usages
            .iter()
            .any(|u| u.pin == 14 && u.operation == "ADC"));
    }

    #[test]
    fn pin_mode_output_still_conflicts_with_adc() {
        let code = "\
void setup() {
  pinMode(A0, OUTPUT);
}
void loop() {
  int sensor = analogRead(A0);
}
";
        let report = scan_sketch_pins_from_sources(
            &[("main.ino".to_string(), code.to_string())],
            "arduino:avr:uno",
        );
        assert!(report.diagnostics.iter().any(|d| d.pin == 14
            && d.severity == "conflict"
            && d.title == "Pin Peripheral Conflict"));
    }

    #[test]
    fn resolves_uno_analog_pins_and_reports_clean_assignment() {
        let code = "\
// pinMode(34, OUTPUT); should be ignored in comment
void setup() {
  pinMode(13, OUTPUT);
  analogRead(A0);
}
";
        let report = scan_sketch_pins_from_sources(
            &[("blink.ino".to_string(), code.to_string())],
            "arduino:avr:uno",
        );
        assert_eq!(report.conflict_count, 0);
        assert_eq!(report.warning_count, 0);
        assert_eq!(report.usages.len(), 2);
        assert_eq!(report.usages[0].pin, 13);
        assert_eq!(report.usages[1].pin, 14);
    }
}
