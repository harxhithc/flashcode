//! Workspace-scoped persistence for the last compile result.
//!
//! Compile diagnostics used to live only in per-window memory, so a failure
//! observed by the user (or by a previous agent run) vanished as soon as a new
//! run started. This module stores the latest result on disk, keyed by the
//! project directory, so every agent run and the repair-context builder can see
//! the same authoritative state.

use crate::engine::diagnostics::DiagnosticReport;
use crate::engine::platform::resolve_project_data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(0);

const COMPILE_STATE_DIR: &str = "compile-state";
const COMPILE_STATE_FILE: &str = "last-compile.json";
const MAX_LOG_TAIL_CHARS: usize = 8_000;

/// A durable snapshot of the most recent compile for a workspace.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompileStateSnapshot {
    /// Canonical sketch directory this result belongs to.
    pub sketch_dir: String,
    pub fqbn: String,
    pub success: bool,
    /// `compile`, `upload`, `agent-verify`, ...
    pub source: String,
    pub updated_at_ms: u64,
    pub elapsed_ms: u64,
    pub report: DiagnosticReport,
    pub stdout_tail: String,
    pub stderr_tail: String,
}

impl CompileStateSnapshot {
    /// Builds a snapshot from a finished toolchain run.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        sketch_dir: &Path,
        fqbn: &str,
        success: bool,
        source: &str,
        elapsed_ms: u128,
        report: DiagnosticReport,
        stdout: &str,
        stderr: &str,
    ) -> Self {
        let canonical = fs::canonicalize(sketch_dir).unwrap_or_else(|_| sketch_dir.to_path_buf());
        Self {
            sketch_dir: canonical.to_string_lossy().to_string(),
            fqbn: fqbn.to_string(),
            success,
            source: source.to_string(),
            updated_at_ms: now_ms(),
            elapsed_ms: elapsed_ms.min(u64::MAX as u128) as u64,
            report,
            stdout_tail: tail_chars(stdout, MAX_LOG_TAIL_CHARS),
            stderr_tail: tail_chars(stderr, MAX_LOG_TAIL_CHARS),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn tail_chars(input: &str, max_chars: usize) -> String {
    let total = input.chars().count();
    if total <= max_chars {
        return input.to_string();
    }
    input.chars().skip(total - max_chars).collect()
}

/// Path of the persisted compile state for a workspace.
pub fn compile_state_path(sketch_dir: &Path) -> PathBuf {
    resolve_project_data_dir(COMPILE_STATE_DIR, sketch_dir).join(COMPILE_STATE_FILE)
}

/// Writes the snapshot atomically so a crash cannot leave truncated JSON.
pub fn save(sketch_dir: &Path, snapshot: &CompileStateSnapshot) -> Result<(), String> {
    let path = compile_state_path(sketch_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Failed to create compile-state directory '{}': {}",
                parent.display(),
                e
            )
        })?;
    }
    let json = serde_json::to_string_pretty(snapshot)
        .map_err(|e| format!("Failed to serialize compile state: {}", e))?;
    let tmp = path.with_extension(format!(
        "tmp-{}-{}",
        std::process::id(),
        NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    fs::write(&tmp, json)
        .map_err(|e| format!("Failed to write compile state '{}': {}", tmp.display(), e))?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!(
            "Failed to activate compile state '{}': {}",
            path.display(),
            e
        )
    })
}

/// Loads the persisted snapshot, if any. Corrupt files are ignored.
pub fn load(sketch_dir: &Path) -> Option<CompileStateSnapshot> {
    let contents = fs::read_to_string(compile_state_path(sketch_dir)).ok()?;
    serde_json::from_str(&contents).ok()
}

/// Removes the persisted snapshot for a workspace.
pub fn clear(sketch_dir: &Path) -> Result<(), String> {
    let path = compile_state_path(sketch_dir);
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!(
            "Failed to clear compile state '{}': {}",
            path.display(),
            e
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::diagnostics::{CompilerDiagnostic, DiagnosticReport, DiagnosticSeverity};

    fn report(success: bool) -> DiagnosticReport {
        DiagnosticReport {
            success,
            raw_error_count: if success { 0 } else { 1 },
            raw_warning_count: 0,
            diagnostics: if success {
                Vec::new()
            } else {
                vec![CompilerDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    file: "main.ino".to_string(),
                    abs_path: None,
                    line: 12,
                    column: Some(5),
                    message: "expected ';' before '}'".to_string(),
                    code: None,
                    source_line: None,
                    context_lines: Vec::new(),
                    notes: Vec::new(),
                }]
            },
            used_libraries: Vec::new(),
            used_platforms: Vec::new(),
            include_chains: Vec::new(),
            summary: if success {
                "Build succeeded".to_string()
            } else {
                "1 error".to_string()
            },
        }
    }

    #[test]
    fn snapshot_round_trips_through_disk() {
        let dir = std::env::temp_dir().join(format!("fc_compile_state_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let snapshot = CompileStateSnapshot::new(
            &dir,
            "esp32:esp32:esp32cam",
            false,
            "compile",
            1234,
            report(false),
            "stdout",
            "main.ino:12:5: error: expected ';' before '}'",
        );
        save(&dir, &snapshot).unwrap();

        // A fresh path lookup (simulating a new run/restart) sees the same data.
        let loaded = load(&dir).expect("persisted snapshot");
        assert_eq!(loaded, snapshot);
        assert_eq!(loaded.report.diagnostics.len(), 1);

        clear(&dir).unwrap();
        assert!(load(&dir).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn log_tails_are_bounded_by_chars() {
        let long = "é".repeat(MAX_LOG_TAIL_CHARS + 10);
        let tail = tail_chars(&long, MAX_LOG_TAIL_CHARS);
        assert_eq!(tail.chars().count(), MAX_LOG_TAIL_CHARS);
    }
}
