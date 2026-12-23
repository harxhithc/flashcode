#[cfg(feature = "proprietary")]
use crate::commands::fs_dialogs::run_pick_attachment_paths_dialog;
use crate::commands::fs_dialogs::{
    run_open_file_dialog, run_save_as_dialog, OpenFileResult, SaveFileResult,
};
use crate::engine::error::AppError;
use crate::engine::paths::validate_safe_user_path;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchFileInfo {
    pub name: String,
    pub path: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchFilesResult {
    pub success: bool,
    pub sketch_dir: Option<String>,
    pub dir_name: Option<String>,
    pub primary_file_name: Option<String>,
    pub primary_file_path: Option<String>,
    pub active_file_path: Option<String>,
    pub files: Vec<SketchFileInfo>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchbookFileItem {
    pub name: String,
    pub path: String,
    pub is_main: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchbookEntry {
    pub name: String,
    pub dir_path: String,
    pub main_file: String,
    pub files: Vec<SketchbookFileItem>,
    pub modified: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchbookResponse {
    pub sketchbook_dir: String,
    pub sketches: Vec<SketchbookEntry>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SketchCreateResult {
    pub success: bool,
    pub name: String,
    pub dir_path: String,
    pub main_file: String,
    pub content: String,
}

pub fn sanitize_sketch_name(raw: Option<String>) -> Result<String, AppError> {
    let candidate = match raw {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            return Ok(format!("sketch_{}", ts));
        }
    };

    let clean: String = candidate
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if clean.is_empty()
        || clean == "."
        || clean == ".."
        || crate::engine::platform_fs::is_windows_reserved_name(&clean)
    {
        return Err(AppError::InvalidInput(
            "Sketch name must contain valid alphanumeric characters, '_' or '-'".into(),
        ));
    }
    Ok(clean)
}

#[tauri::command]
pub async fn read_file_content(path: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || {
        let safe_path = validate_safe_user_path(&path, true)?;
        Ok(fs::read_to_string(&safe_path)?)
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to read file: {}", e)))?
}

#[tauri::command]
pub async fn write_file_content(path: String, content: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let safe_path = validate_safe_user_path(&path, false)?;
        if let Some(parent) = safe_path.parent() {
            fs::create_dir_all(parent)?;
        }
        Ok(fs::write(&safe_path, content)?)
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to write file: {}", e)))?
}

fn window_hwnd_raw(window: &tauri::Window) -> isize {
    #[cfg(windows)]
    {
        window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        0
    }
}

#[tauri::command]
pub async fn open_file_dialog(window: tauri::Window) -> Result<OpenFileResult, AppError> {
    let hwnd = window_hwnd_raw(&window);
    tokio::task::spawn_blocking(move || run_open_file_dialog(hwnd))
        .await
        .map_err(|e| AppError::Io(format!("Failed to open file dialog: {}", e)))
}

#[tauri::command]
pub async fn save_as_dialog(
    window: tauri::Window,
    current_name: Option<String>,
    content: String,
) -> Result<SaveFileResult, AppError> {
    let hwnd = window_hwnd_raw(&window);
    tokio::task::spawn_blocking(move || run_save_as_dialog(current_name, &content, hwnd))
        .await
        .map_err(|e| AppError::Io(format!("Failed to open save dialog: {}", e)))
}

#[tauri::command]
pub async fn get_adjacent_sketch_files(file_path: String) -> Result<SketchFilesResult, AppError> {
    tokio::task::spawn_blocking(move || get_adjacent_sketch_files_sync(file_path))
        .await
        .map_err(|e| AppError::Io(format!("Failed to scan sketch files: {}", e)))?
}

const MAX_ADJACENT_SKETCH_FILE_BYTES: u64 = 4 * 1024 * 1024;

fn get_adjacent_sketch_files_sync(file_path: String) -> Result<SketchFilesResult, AppError> {
    let safe_target = validate_safe_user_path(&file_path, true)?;
    let display_target = crate::engine::platform_fs::strip_verbatim_prefix(&safe_target);
    let Some(parent) = display_target.parent() else {
        return Ok(SketchFilesResult {
            success: false,
            sketch_dir: None,
            dir_name: None,
            primary_file_name: None,
            primary_file_path: None,
            active_file_path: Some(file_path),
            files: Vec::new(),
            error: Some("File has no parent directory".to_string()),
        });
    };

    let dir_name = parent
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut files = Vec::new();
    let mut primary_file_name = None;
    let mut primary_file_path = None;

    for entry in fs::read_dir(parent)? {
        let entry = entry?;
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(ext) = p.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext_lower = ext.to_lowercase();
        if !matches!(
            ext_lower.as_str(),
            "ino" | "cpp" | "c" | "h" | "hpp" | "flashcode"
        ) {
            continue;
        }
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let file_len = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        if file_len > MAX_ADJACENT_SKETCH_FILE_BYTES {
            eprintln!(
                "[fs] Skipping oversized sketch file '{}' ({} bytes > {} byte limit)",
                name, file_len, MAX_ADJACENT_SKETCH_FILE_BYTES
            );
            continue;
        }
        let content = fs::read_to_string(&p)
            .map_err(|e| AppError::Io(format!("Failed to read sketch file '{}': {}", name, e)))?;
        let p_str = p.to_string_lossy().to_string();

        if (ext_lower == "ino" || ext_lower == "flashcode")
            && (primary_file_path.is_none() || name.starts_with(&dir_name))
        {
            primary_file_name = Some(name.clone());
            primary_file_path = Some(p_str.clone());
        }

        files.push(SketchFileInfo {
            name,
            path: p_str,
            content,
        });
    }

    Ok(SketchFilesResult {
        success: !files.is_empty(),
        sketch_dir: Some(parent.to_string_lossy().to_string()),
        dir_name: Some(dir_name),
        primary_file_name,
        primary_file_path,
        active_file_path: Some(display_target.to_string_lossy().to_string()),
        files,
        error: None,
    })
}

fn collect_sketch_dir_files(
    dir_path: &Path,
    dir_name: &str,
) -> (Vec<SketchbookFileItem>, String, u64) {
    let mut files = Vec::new();
    let mut main_file = String::new();
    let mut max_modified = 0;

    if let Ok(dir_entries) = fs::read_dir(dir_path) {
        for de in dir_entries.flatten() {
            let fpath = de.path();
            if !fpath.is_file() {
                continue;
            }
            let Some(ext) = fpath.extension().and_then(|s| s.to_str()) else {
                continue;
            };
            let ext_lower = ext.to_ascii_lowercase();
            if !matches!(ext_lower.as_str(), "ino" | "cpp" | "h" | "c" | "hpp") {
                continue;
            }
            let fname = fpath
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let is_main =
                fname.eq_ignore_ascii_case(&format!("{}.ino", dir_name)) || ext_lower == "ino";
            let path_str = fpath.to_string_lossy().to_string();
            if is_main && main_file.is_empty() {
                main_file = path_str.clone();
            }
            if let Ok(secs) = de.metadata().and_then(|m| m.modified()).map(|t| {
                t.duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0)
            }) {
                max_modified = max_modified.max(secs);
            }
            files.push(SketchbookFileItem {
                name: fname,
                path: path_str,
                is_main,
            });
        }
    }

    if main_file.is_empty() {
        if let Some(first) = files.first() {
            main_file = first.path.clone();
        }
    }

    (files, main_file, max_modified)
}

#[tauri::command]
pub async fn get_sketchbook_sketches() -> Result<SketchbookResponse, AppError> {
    tokio::task::spawn_blocking(get_sketchbook_sketches_sync)
        .await
        .map_err(|e| AppError::Io(format!("Failed to scan sketchbook: {}", e)))?
}

fn get_sketchbook_sketches_sync() -> Result<SketchbookResponse, AppError> {
    let sb_path = crate::engine::platform_fs::resolve_sketchbook_dir();
    let sketchbook_dir = sb_path.to_string_lossy().to_string();

    let mut sketches = Vec::new();
    if sb_path.is_dir() {
        if let Ok(entries) = fs::read_dir(&sb_path) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let dir_name = p
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                if dir_name.starts_with('.') || dir_name == "libraries" || dir_name == "hardware" {
                    continue;
                }
                let (files, main_file, max_modified) = collect_sketch_dir_files(&p, &dir_name);
                if !files.is_empty() {
                    sketches.push(SketchbookEntry {
                        name: dir_name,
                        dir_path: p.to_string_lossy().to_string(),
                        main_file,
                        files,
                        modified: max_modified * 1000,
                    });
                }
            }
        }
    }

    Ok(SketchbookResponse {
        sketchbook_dir,
        sketches,
    })
}

#[tauri::command]
pub async fn create_sketchbook_sketch(
    sketch_name: Option<String>,
) -> Result<SketchCreateResult, AppError> {
    tokio::task::spawn_blocking(move || create_sketchbook_sketch_sync(sketch_name))
        .await
        .map_err(|e| AppError::Io(format!("Failed to create sketch: {}", e)))?
}

fn create_sketchbook_sketch_sync(
    sketch_name: Option<String>,
) -> Result<SketchCreateResult, AppError> {
    let sb_dir = crate::engine::platform_fs::resolve_sketchbook_dir();
    let has_explicit_name = sketch_name
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let mut name = sanitize_sketch_name(sketch_name)?;

    let mut sketch_dir = sb_dir.join(&name);
    let mut main_file_path = sketch_dir.join(format!("{}.ino", name));
    if sketch_dir.exists() || main_file_path.exists() {
        if has_explicit_name {
            return Err(AppError::InvalidInput(format!(
                "Sketch '{}' already exists in {}",
                name,
                sketch_dir.display()
            )));
        }
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(1);
        name = format!("{}_{}", name, nanos);
        sketch_dir = sb_dir.join(&name);
        main_file_path = sketch_dir.join(format!("{}.ino", name));
    }

    fs::create_dir_all(&sketch_dir)?;

    let default_content = "void setup() {\n  // put your setup code here, to run once:\n\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n\n}\n".to_string();
    fs::write(&main_file_path, &default_content)?;

    Ok(SketchCreateResult {
        success: true,
        name,
        dir_path: sketch_dir.to_string_lossy().to_string(),
        main_file: main_file_path.to_string_lossy().to_string(),
        content: default_content,
    })
}

#[tauri::command]
pub async fn pick_attachment_paths(window: tauri::Window) -> Result<Vec<String>, AppError> {
    #[cfg(not(feature = "proprietary"))]
    {
        let _ = window;
        Err(AppError::FeatureUnavailable(
            "Attachment picker is only available in FlashCode Full edition.".into(),
        ))
    }
    #[cfg(feature = "proprietary")]
    {
        let hwnd = window_hwnd_raw(&window);
        tokio::task::spawn_blocking(move || run_pick_attachment_paths_dialog(hwnd))
            .await
            .map_err(|e| AppError::Io(format!("Failed to open attachment picker: {}", e)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_parent_traversal_and_system_paths() {
        assert!(matches!(
            validate_safe_user_path("/tmp/../etc/passwd", false),
            Err(AppError::InvalidInput(_))
        ));
        #[cfg(unix)]
        assert!(matches!(
            validate_safe_user_path("/etc/passwd", true),
            Err(AppError::PolicyBlocked(_))
        ));
        #[cfg(windows)]
        {
            let sys_root =
                std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
            let hosts = Path::new(&sys_root).join(r"System32\drivers\etc\hosts");
            assert!(matches!(
                validate_safe_user_path(&hosts.to_string_lossy(), true),
                Err(AppError::PolicyBlocked(_))
            ));
            let blocked_new = Path::new(&sys_root).join(r"System32\flashcode_blocked_check.txt");
            assert!(matches!(
                validate_safe_user_path(&blocked_new.to_string_lossy(), false),
                Err(AppError::PolicyBlocked(_))
            ));
        }
    }

    #[test]
    fn sanitizes_sketch_name_against_separators() {
        assert_eq!(
            sanitize_sketch_name(Some("my_blink-1".into())).unwrap(),
            "my_blink-1"
        );
        assert_eq!(
            sanitize_sketch_name(Some("../evil/blink".into())).unwrap(),
            "evilblink"
        );
        assert!(sanitize_sketch_name(Some("///".into())).is_err());
    }

    #[test]
    fn get_adjacent_sketch_files_skips_oversized_file_cleanly() {
        let dir = std::env::temp_dir().join(format!("fc_fs_cap_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let main_ino = dir.join("main.ino");
        fs::write(&main_ino, "void setup(){} void loop(){}").unwrap();
        let huge_h = dir.join("huge_font.h");
        let f = fs::File::create(&huge_h).unwrap();
        f.set_len(MAX_ADJACENT_SKETCH_FILE_BYTES + 1).unwrap();

        let res = get_adjacent_sketch_files_sync(main_ino.to_string_lossy().to_string()).unwrap();
        assert!(res.success);
        assert_eq!(res.files.len(), 1);
        assert_eq!(res.files[0].name, "main.ino");

        let _ = fs::remove_dir_all(&dir);
    }
}
