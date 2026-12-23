use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const CONTEXT_RADIUS_LINES: usize = 6;
const MAX_DIAGNOSTICS_DEFAULT: usize = 30;
const MAX_NOTES_PER_DIAGNOSTIC: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticSeverity {
    Error,
    Warning,
    Note,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticContextLine {
    pub line: usize,
    pub text: String,
    pub is_target: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompilerDiagnostic {
    pub severity: DiagnosticSeverity,
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub abs_path: Option<String>,
    pub line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<usize>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_line: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context_lines: Vec<DiagnosticContextLine>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsedLibraryInfo {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsedPlatformInfo {
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticReport {
    pub success: bool,
    pub raw_error_count: usize,
    pub raw_warning_count: usize,
    pub diagnostics: Vec<CompilerDiagnostic>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub used_libraries: Vec<UsedLibraryInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub used_platforms: Vec<UsedPlatformInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub include_chains: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone)]
struct ParsedLocation {
    file: String,
    line: usize,
    column: Option<usize>,
    rest: String,
}

fn has_windows_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn parse_file_line_col(raw_line: &str) -> Option<ParsedLocation> {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() {
        return None;
    }

    let start_idx = if has_windows_drive_prefix(trimmed) {
        2
    } else {
        0
    };
    let rest_after_drive = &trimmed[start_idx..];
    let colon1 = rest_after_drive.find(':')?;
    let file_part = trimmed[..start_idx + colon1].trim();
    if file_part.is_empty() {
        return None;
    }

    let after_file = &rest_after_drive[colon1 + 1..];
    let mut parts = after_file.splitn(3, ':');
    let line_str = parts.next()?.trim();
    let line = line_str.parse::<usize>().ok()?;
    if line == 0 {
        return None;
    }

    let second = parts.next().unwrap_or("");
    let third = parts.next();

    let (column, rest) = if let Ok(col) = second.trim().parse::<usize>() {
        (Some(col), third.unwrap_or("").trim().to_string())
    } else {
        let mut combined = second.to_string();
        if let Some(t) = third {
            combined.push(':');
            combined.push_str(t);
        }
        (None, combined.trim().to_string())
    };

    Some(ParsedLocation {
        file: file_part.to_string(),
        line,
        column,
        rest,
    })
}

/// Normalizes a compiler file path against staging directories and `sketch_dir`.
/// Returns `(display_relative_or_clean_path, optional_existing_abs_path)`.
fn normalize_diagnostic_path(
    raw_file: &str,
    sketch_dir: Option<&Path>,
) -> (String, Option<String>) {
    let cleaned = raw_file.trim().replace('\\', "/");

    // Strip FlashCode staging prefix: `.../.cache/flashcode/staging/<id>/<rel>`
    let stripped_staging = if let Some(idx) = cleaned.find("/.cache/flashcode/staging/") {
        let after = &cleaned[idx + "/.cache/flashcode/staging/".len()..];
        if let Some(slash) = after.find('/') {
            after[slash + 1..].to_string()
        } else {
            cleaned.clone()
        }
    } else {
        cleaned.clone()
    };

    if let Some(dir) = sketch_dir {
        let dir_norm = dir.to_string_lossy().replace('\\', "/");
        let dir_prefix = if dir_norm.ends_with('/') {
            dir_norm.clone()
        } else {
            format!("{}/", dir_norm)
        };

        if let Some(rel) = cleaned.strip_prefix(&dir_prefix) {
            let abs = dir.join(rel);
            return (
                rel.to_string(),
                abs.exists().then(|| abs.to_string_lossy().to_string()),
            );
        }

        let candidate = dir.join(&stripped_staging);
        if candidate.is_file() {
            return (
                stripped_staging,
                Some(candidate.to_string_lossy().to_string()),
            );
        }
    }

    let raw_path = PathBuf::from(raw_file.trim());
    let abs = if raw_path.is_file() {
        Some(raw_path.to_string_lossy().to_string())
    } else {
        None
    };

    (stripped_staging, abs)
}

pub fn classify_diagnostic_code(message: &str) -> Option<String> {
    let lower = message.to_ascii_lowercase();
    if lower.contains("no matching function for call to") {
        Some("no_matching_function".to_string())
    } else if lower.contains("no such file or directory") {
        Some("missing_header".to_string())
    } else if lower.contains("was not declared in this scope") {
        Some("undeclared_identifier".to_string())
    } else if lower.contains("has no member named") {
        Some("no_member".to_string())
    } else if lower.contains("cannot convert") || lower.contains("invalid conversion") {
        Some("type_mismatch".to_string())
    } else if lower.contains("redefinition of") || lower.contains("previously defined here") {
        Some("redefinition".to_string())
    } else if lower.contains("expected ") {
        Some("syntax_error".to_string())
    } else if lower.contains("undefined reference to") {
        Some("linker_undefined_reference".to_string())
    } else if lower.contains("multiple libraries were found") {
        Some("multiple_libraries".to_string())
    } else if lower.contains("platform '") && lower.contains("not found") {
        Some("missing_platform".to_string())
    } else {
        None
    }
}

fn read_source_context(
    file_rel: &str,
    abs_path: Option<&str>,
    sketch_dir: Option<&Path>,
    target_line: usize,
) -> (Option<String>, Vec<DiagnosticContextLine>) {
    if target_line == 0 {
        return (None, Vec::new());
    }

    let path_to_read = abs_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| sketch_dir.map(|d| d.join(file_rel)).filter(|p| p.is_file()));

    let Some(path) = path_to_read else {
        return (None, Vec::new());
    };

    let Ok(content) = fs::read_to_string(&path) else {
        return (None, Vec::new());
    };

    let lines: Vec<&str> = content.lines().collect();
    if target_line > lines.len() {
        return (None, Vec::new());
    }

    let source_line = Some(lines[target_line - 1].to_string());
    let start = target_line.saturating_sub(CONTEXT_RADIUS_LINES).max(1);
    let end = (target_line + CONTEXT_RADIUS_LINES).min(lines.len());

    let context_lines = (start..=end)
        .map(|ln| DiagnosticContextLine {
            line: ln,
            text: lines[ln - 1].to_string(),
            is_target: ln == target_line,
        })
        .collect();

    (source_line, context_lines)
}

fn parse_table_row(line: &str) -> Option<(String, String, Option<String>)> {
    // Arduino CLI formats:
    // `RadioLib               7.1.2      /home/user/Arduino/libraries/RadioLib`
    // `esp32:esp32            2.0.14     /home/user/.arduino15/packages/esp32/hardware/esp32/2.0.14`
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with("---") {
        return None;
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() >= 3 {
        let name = parts[0].to_string();
        let version = parts[1].to_string();
        let path = parts[2..].join(" ");
        Some((name, version, Some(path)))
    } else if parts.len() == 2 {
        Some((parts[0].to_string(), parts[1].to_string(), None))
    } else {
        None
    }
}

pub fn parse_compiler_diagnostics(
    raw_output: &str,
    sketch_dir: Option<&Path>,
    success: bool,
) -> DiagnosticReport {
    let mut diagnostics: Vec<CompilerDiagnostic> = Vec::new();
    let mut used_libraries: Vec<UsedLibraryInfo> = Vec::new();
    let mut used_platforms: Vec<UsedPlatformInfo> = Vec::new();
    let mut include_chains: Vec<String> = Vec::new();
    let mut seen_diag_keys: HashSet<(String, usize, Option<usize>, DiagnosticSeverity, String)> =
        HashSet::new();

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum TableMode {
        None,
        UsedLibrary,
        UsedPlatform,
    }

    let mut table_mode = TableMode::None;
    let mut pending_multi_lib_header: Option<String> = None;

    for raw_line in raw_output.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            table_mode = TableMode::None;
            pending_multi_lib_header = None;
            continue;
        }

        // Detect Arduino CLI summary tables
        if trimmed.starts_with("Used library") {
            table_mode = TableMode::UsedLibrary;
            continue;
        }
        if trimmed.starts_with("Used platform") {
            table_mode = TableMode::UsedPlatform;
            continue;
        }
        if table_mode == TableMode::UsedLibrary {
            if trimmed.starts_with("Library") && trimmed.contains("Version") {
                continue;
            }
            if let Some((name, version, path)) = parse_table_row(trimmed) {
                if !used_libraries.iter().any(|l| l.name == name) {
                    used_libraries.push(UsedLibraryInfo {
                        name,
                        version: Some(version),
                        path,
                        header: None,
                    });
                }
                continue;
            } else {
                table_mode = TableMode::None;
            }
        }
        if table_mode == TableMode::UsedPlatform {
            if trimmed.starts_with("Platform") && trimmed.contains("Version") {
                continue;
            }
            if let Some((platform, version, path)) = parse_table_row(trimmed) {
                if !used_platforms.iter().any(|p| p.platform == platform) {
                    used_platforms.push(UsedPlatformInfo {
                        platform,
                        version: Some(version),
                        path,
                    });
                }
                continue;
            } else {
                table_mode = TableMode::None;
            }
        }

        // Multiple libraries found for "X.h"
        if let Some(after) = trimmed.strip_prefix("Multiple libraries were found for \"") {
            if let Some(end_q) = after.find('"') {
                pending_multi_lib_header = Some(after[..end_q].to_string());
            }
            continue;
        }
        if let Some(used_path) = trimmed.strip_prefix("Used:") {
            let path = used_path.trim().to_string();
            let lib_name = Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            if let Some(existing) = used_libraries.iter_mut().find(|l| l.name == lib_name) {
                if existing.header.is_none() {
                    existing.header = pending_multi_lib_header.clone();
                }
                if existing.path.is_none() {
                    existing.path = Some(path);
                }
            } else {
                used_libraries.push(UsedLibraryInfo {
                    name: lib_name,
                    version: None,
                    path: Some(path),
                    header: pending_multi_lib_header.clone(),
                });
            }
            continue;
        }
        if trimmed.starts_with("Not used:") {
            continue;
        }

        // Track `In file included from ...` / `from ...`
        if trimmed.starts_with("In file included from ") || trimmed.starts_with("from ") {
            if include_chains.len() < 20 {
                include_chains.push(trimmed.to_string());
            }
            continue;
        }

        // Parse standard GCC/Clang `file:line[:col]: severity: message`
        if let Some(loc) = parse_file_line_col(trimmed) {
            const SEVERITY_PREFIXES: &[(&str, DiagnosticSeverity)] = &[
                ("fatal error:", DiagnosticSeverity::Error),
                ("error:", DiagnosticSeverity::Error),
                ("warning:", DiagnosticSeverity::Warning),
                ("note:", DiagnosticSeverity::Note),
            ];
            let rest_lower = loc.rest.to_ascii_lowercase();
            let parsed_sev = SEVERITY_PREFIXES.iter().find_map(|(prefix, sev)| {
                rest_lower
                    .starts_with(prefix)
                    .then(|| (*sev, loc.rest[prefix.len()..].trim().to_string()))
            });

            if let Some((sev, msg)) = parsed_sev {
                if sev == DiagnosticSeverity::Note {
                    if let Some(last) = diagnostics.last_mut() {
                        if last.notes.len() < MAX_NOTES_PER_DIAGNOSTIC {
                            let (norm_file, _) = normalize_diagnostic_path(&loc.file, sketch_dir);
                            last.notes
                                .push(format!("{}:{}: {}", norm_file, loc.line, msg));
                        }
                    }
                    continue;
                }

                let (norm_file, abs_path) = normalize_diagnostic_path(&loc.file, sketch_dir);
                let dedup_key = (norm_file.clone(), loc.line, loc.column, sev, msg.clone());
                if !seen_diag_keys.insert(dedup_key) {
                    continue;
                }

                let code = classify_diagnostic_code(&msg);
                let (source_line, context_lines) =
                    read_source_context(&norm_file, abs_path.as_deref(), sketch_dir, loc.line);

                diagnostics.push(CompilerDiagnostic {
                    severity: sev,
                    file: norm_file,
                    abs_path,
                    line: loc.line,
                    column: loc.column,
                    message: msg,
                    code,
                    source_line,
                    context_lines,
                    notes: Vec::new(),
                });
                continue;
            }
        }

        // Capture linker `undefined reference to ...` or standalone `error:` lines
        let lower = trimmed.to_ascii_lowercase();
        let synthetic = if lower.contains("undefined reference to") {
            Some((
                "linker",
                trimmed.to_string(),
                Some("linker_undefined_reference".to_string()),
            ))
        } else if lower.starts_with("error:") || lower.starts_with("fatal error:") {
            let msg = trimmed
                .split_once(':')
                .map(|(_, m)| m.trim().to_string())
                .unwrap_or_else(|| trimmed.to_string());
            let code = classify_diagnostic_code(&msg);
            Some(("compiler", msg, code))
        } else {
            None
        };
        if let Some((source, msg, code)) = synthetic {
            let dedup_key = (
                source.to_string(),
                0,
                None,
                DiagnosticSeverity::Error,
                msg.clone(),
            );
            if seen_diag_keys.insert(dedup_key) {
                diagnostics.push(CompilerDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    file: source.to_string(),
                    abs_path: None,
                    line: 0,
                    column: None,
                    message: msg,
                    code,
                    source_line: None,
                    context_lines: Vec::new(),
                    notes: Vec::new(),
                });
            }
        }
    }

    // Sort errors before warnings while preserving relative order
    diagnostics.sort_by_key(|d| match d.severity {
        DiagnosticSeverity::Error => 0,
        DiagnosticSeverity::Warning => 1,
        _ => 2,
    });

    let raw_error_count = diagnostics
        .iter()
        .filter(|d| d.severity == DiagnosticSeverity::Error)
        .count();
    let raw_warning_count = diagnostics
        .iter()
        .filter(|d| d.severity == DiagnosticSeverity::Warning)
        .count();

    if diagnostics.len() > MAX_DIAGNOSTICS_DEFAULT {
        diagnostics.truncate(MAX_DIAGNOSTICS_DEFAULT);
    }

    let summary = if success && raw_error_count == 0 {
        format!(
            "Compilation succeeded ({} warning(s), {} used libraries).",
            raw_warning_count,
            used_libraries.len()
        )
    } else if let Some(first) = diagnostics
        .iter()
        .find(|d| d.severity == DiagnosticSeverity::Error)
    {
        format!(
            "{} error(s), {} warning(s). Primary: {}:{}: {}",
            raw_error_count, raw_warning_count, first.file, first.line, first.message
        )
    } else {
        format!(
            "Compilation {} ({} error(s), {} warning(s)).",
            if success { "succeeded" } else { "failed" },
            raw_error_count,
            raw_warning_count
        )
    };

    DiagnosticReport {
        success,
        raw_error_count,
        raw_warning_count,
        diagnostics,
        used_libraries,
        used_platforms,
        include_chains,
        summary,
    }
}

#[cfg(test)]
#[path = "diagnostics_tests.rs"]
mod tests;
