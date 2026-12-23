use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
#[cfg(not(windows))]
use std::process::{Command, Output};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct OpenFileResult {
    pub success: bool,
    pub canceled: bool,
    pub fallback: bool,
    pub path: Option<String>,
    pub name: Option<String>,
    pub content: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SaveFileResult {
    pub success: bool,
    pub canceled: bool,
    pub fallback: bool,
    pub path: Option<String>,
    pub name: Option<String>,
    pub error: Option<String>,
}

fn empty_open(canceled: bool, fallback: bool) -> OpenFileResult {
    OpenFileResult {
        success: false,
        canceled,
        fallback,
        path: None,
        name: None,
        content: None,
        error: None,
    }
}

fn empty_save(canceled: bool, fallback: bool) -> SaveFileResult {
    SaveFileResult {
        success: false,
        canceled,
        fallback,
        path: None,
        name: None,
        error: None,
    }
}

#[cfg(not(windows))]
fn parse_dialog_path(output: &Output) -> Option<String> {
    if !output.status.success() {
        return None;
    }
    let path_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path_str.is_empty() {
        None
    } else {
        Some(path_str)
    }
}

#[cfg(windows)]
mod win_dialogs {
    use std::path::PathBuf;
    use std::ptr;
    use windows_sys::Win32::UI::Controls::Dialogs::{
        GetOpenFileNameW, GetSaveFileNameW, OFN_ALLOWMULTISELECT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
        OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };

    use crate::engine::platform::to_wide_null;

    fn build_filter(pairs: &[(&str, &str)]) -> Vec<u16> {
        let mut out = Vec::new();
        for (label, pattern) in pairs {
            out.extend(label.encode_utf16());
            out.push(0);
            out.extend(pattern.encode_utf16());
            out.push(0);
        }
        out.push(0);
        out
    }

    pub fn open_single_file(
        title: &str,
        filters: &[(&str, &str)],
        hwnd_owner: isize,
    ) -> Option<String> {
        let mut file_buf = vec![0u16; 32_768];
        let title_w = to_wide_null(title);
        let filter_w = build_filter(filters);
        unsafe {
            let mut ofn: OPENFILENAMEW = std::mem::zeroed();
            ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
            ofn.hwndOwner = hwnd_owner as *mut core::ffi::c_void;
            ofn.lpstrFilter = filter_w.as_ptr();
            ofn.nFilterIndex = 1;
            ofn.lpstrFile = file_buf.as_mut_ptr();
            ofn.nMaxFile = file_buf.len() as u32;
            ofn.lpstrTitle = title_w.as_ptr();
            ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
            if GetOpenFileNameW(&mut ofn) != 0 {
                let end = file_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(file_buf.len());
                let path = String::from_utf16_lossy(&file_buf[..end])
                    .trim()
                    .to_string();
                if !path.is_empty() {
                    return Some(path);
                }
            }
        }
        None
    }

    pub fn open_multi_files(
        title: &str,
        filters: &[(&str, &str)],
        hwnd_owner: isize,
    ) -> Vec<String> {
        let mut file_buf = vec![0u16; 65_536];
        let title_w = to_wide_null(title);
        let filter_w = build_filter(filters);
        unsafe {
            let mut ofn: OPENFILENAMEW = std::mem::zeroed();
            ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
            ofn.hwndOwner = hwnd_owner as *mut core::ffi::c_void;
            ofn.lpstrFilter = filter_w.as_ptr();
            ofn.nFilterIndex = 1;
            ofn.lpstrFile = file_buf.as_mut_ptr();
            ofn.nMaxFile = file_buf.len() as u32;
            ofn.lpstrTitle = title_w.as_ptr();
            ofn.Flags = OFN_EXPLORER
                | OFN_ALLOWMULTISELECT
                | OFN_FILEMUSTEXIST
                | OFN_PATHMUSTEXIST
                | OFN_NOCHANGEDIR;
            if GetOpenFileNameW(&mut ofn) == 0 {
                return Vec::new();
            }
        }

        let mut parts = Vec::new();
        let mut start = 0usize;
        while start < file_buf.len() {
            let Some(rel_end) = file_buf[start..].iter().position(|&c| c == 0) else {
                break;
            };
            if rel_end == 0 {
                break;
            }
            parts.push(String::from_utf16_lossy(&file_buf[start..start + rel_end]));
            start += rel_end + 1;
        }

        if parts.is_empty() {
            return Vec::new();
        }
        if parts.len() == 1 {
            return parts;
        }
        let dir = PathBuf::from(&parts[0]);
        parts[1..]
            .iter()
            .map(|name| dir.join(name).to_string_lossy().to_string())
            .collect()
    }

    pub fn save_file(
        title: &str,
        default_name: &str,
        filters: &[(&str, &str)],
        hwnd_owner: isize,
    ) -> Option<String> {
        let mut file_buf = vec![0u16; 32_768];
        for (idx, unit) in default_name
            .encode_utf16()
            .take(file_buf.len() - 1)
            .enumerate()
        {
            file_buf[idx] = unit;
        }
        let title_w = to_wide_null(title);
        let filter_w = build_filter(filters);
        let def_ext = to_wide_null("ino");
        unsafe {
            let mut ofn: OPENFILENAMEW = std::mem::zeroed();
            ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
            ofn.hwndOwner = hwnd_owner as *mut core::ffi::c_void;
            ofn.lpstrFilter = filter_w.as_ptr();
            ofn.nFilterIndex = 1;
            ofn.lpstrFile = file_buf.as_mut_ptr();
            ofn.nMaxFile = file_buf.len() as u32;
            ofn.lpstrTitle = title_w.as_ptr();
            ofn.lpstrDefExt = def_ext.as_ptr();
            ofn.lpstrInitialDir = ptr::null();
            ofn.Flags = OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
            if GetSaveFileNameW(&mut ofn) != 0 {
                let end = file_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(file_buf.len());
                let path = String::from_utf16_lossy(&file_buf[..end])
                    .trim()
                    .to_string();
                if !path.is_empty() {
                    return Some(path);
                }
            }
        }
        None
    }
}

fn finish_open(path_str: String) -> OpenFileResult {
    let file_path = PathBuf::from(&path_str);
    let name = file_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "sketch.ino".to_string());

    match fs::read_to_string(&file_path) {
        Ok(content) => OpenFileResult {
            success: true,
            canceled: false,
            fallback: false,
            path: Some(path_str),
            name: Some(name),
            content: Some(content),
            error: None,
        },
        Err(e) => OpenFileResult {
            success: false,
            canceled: false,
            fallback: false,
            path: Some(path_str),
            name: Some(name),
            content: None,
            error: Some(format!("Failed to read file: {}", e)),
        },
    }
}

pub fn run_open_file_dialog(hwnd_owner: isize) -> OpenFileResult {
    #[cfg(not(windows))]
    let _ = hwnd_owner;
    #[cfg(windows)]
    {
        win_dialogs::open_single_file(
            "Open Sketch / Source File",
            &[
                (
                    "FlashCode & Arduino Sketches (*.ino;*.flashcode;*.flash;*.pde)",
                    "*.ino;*.flashcode;*.flash;*.pde",
                ),
                (
                    "C/C++ Source Files (*.cpp;*.h;*.c;*.hpp)",
                    "*.cpp;*.h;*.c;*.hpp",
                ),
                ("All Files (*.*)", "*.*"),
            ],
            hwnd_owner,
        )
        .map(finish_open)
        .unwrap_or_else(|| empty_open(true, false))
    }

    #[cfg(not(windows))]
    {
        let zenity = Command::new("zenity")
            .args([
                "--file-selection",
                "--title=Open Sketch / Source File",
                "--file-filter=FlashCode & Arduino Sketches (*.ino, *.flashcode, *.flash) | *.ino *.flashcode *.flash *.pde",
                "--file-filter=C/C++ Source Files (*.cpp, *.h) | *.cpp *.h *.c *.hpp",
                "--file-filter=All Files | *",
            ])
            .output();

        if let Ok(output) = zenity {
            return parse_dialog_path(&output)
                .map(finish_open)
                .unwrap_or_else(|| empty_open(true, false));
        }

        let kdialog = Command::new("kdialog")
            .args([
                "--getopenfilename",
                ".",
                "*.ino *.flashcode *.cpp *.h *.c *.hpp | FlashCode & Arduino Sketches",
            ])
            .output();

        match kdialog {
            Ok(output) => parse_dialog_path(&output)
                .map(finish_open)
                .unwrap_or_else(|| empty_open(true, false)),
            Err(_) => empty_open(false, true),
        }
    }
}

pub fn run_pick_attachment_paths_dialog(hwnd_owner: isize) -> Vec<String> {
    #[cfg(not(windows))]
    let _ = hwnd_owner;
    #[cfg(windows)]
    {
        win_dialogs::open_multi_files(
            "Attach Datasheet, Document, or Schematic Image",
            &[
                (
                    "Supported Attachments (*.pdf;*.docx;*.md;*.csv;*.txt;*.png;*.jpg;*.webp)",
                    "*.pdf;*.docx;*.md;*.csv;*.txt;*.png;*.jpg;*.jpeg;*.webp",
                ),
                ("All Files (*.*)", "*.*"),
            ],
            hwnd_owner,
        )
    }

    #[cfg(not(windows))]
    {
        let zenity = Command::new("zenity")
            .args([
                "--file-selection",
                "--multiple",
                "--separator=\n",
                "--title=Attach Datasheet, Document, or Schematic Image",
                "--file-filter=Supported Attachments (*.pdf, *.docx, *.md, *.csv, *.txt, *.png, *.jpg, *.webp) | *.pdf *.PDF *.docx *.DOCX *.md *.csv *.txt *.png *.PNG *.jpg *.jpeg *.JPG *.webp",
                "--file-filter=All Files | *",
            ])
            .output();

        if let Ok(output) = zenity {
            if output.status.success() {
                return String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
            }
            return Vec::new();
        }

        let kdialog = Command::new("kdialog")
            .args([
                "--getopenfilename",
                ".",
                "*.pdf *.docx *.md *.csv *.txt *.png *.jpg *.jpeg *.webp | Supported Attachments",
            ])
            .output();
        if let Ok(output) = kdialog {
            if let Some(p) = parse_dialog_path(&output) {
                return vec![p];
            }
        }
        Vec::new()
    }
}

fn finish_save(mut path_str: String, content: &str, ensure_sketch_dir: bool) -> SaveFileResult {
    let mut path = PathBuf::from(&path_str);
    if ensure_sketch_dir && path.extension().is_none() {
        path_str.push_str(".ino");
        path = PathBuf::from(&path_str);
    }

    if ensure_sketch_dir {
        if let Some(stem) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
        {
            if let Some(parent) = path.parent() {
                let parent_name = parent.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if parent_name != stem {
                    let nested_dir = parent.join(&stem);
                    if let Err(e) = fs::create_dir_all(&nested_dir) {
                        return SaveFileResult {
                            success: false,
                            canceled: false,
                            fallback: false,
                            path: Some(path_str),
                            name: None,
                            error: Some(format!("Failed to create sketch directory: {}", e)),
                        };
                    }
                    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("ino");
                    path = nested_dir.join(format!("{}.{}", stem, ext));
                    path_str = path.to_string_lossy().to_string();
                }
            }
        }
    }

    if let Some(parent) = path.parent() {
        if let Err(e) = fs::create_dir_all(parent) {
            return SaveFileResult {
                success: false,
                canceled: false,
                fallback: false,
                path: Some(path_str),
                name: None,
                error: Some(format!("Failed to create parent directory: {}", e)),
            };
        }
    }

    match fs::write(&path, content) {
        Ok(()) => {
            let name = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "sketch.ino".to_string());
            SaveFileResult {
                success: true,
                canceled: false,
                fallback: false,
                path: Some(path_str),
                name: Some(name),
                error: None,
            }
        }
        Err(e) => SaveFileResult {
            success: false,
            canceled: false,
            fallback: false,
            path: Some(path_str),
            name: None,
            error: Some(format!("Failed to save: {}", e)),
        },
    }
}

pub fn run_save_as_dialog(
    current_name: Option<String>,
    content: &str,
    hwnd_owner: isize,
) -> SaveFileResult {
    #[cfg(not(windows))]
    let _ = hwnd_owner;
    let mut default_name = current_name.unwrap_or_else(|| "sketch.ino".to_string());
    if !default_name.ends_with(".ino")
        && !default_name.ends_with(".flashcode")
        && !default_name.ends_with(".cpp")
    {
        default_name.push_str(".ino");
    }

    #[cfg(windows)]
    {
        win_dialogs::save_file(
            "Save FlashCode Sketch",
            &default_name,
            &[
                (
                    "FlashCode & Arduino Sketches (*.ino;*.flashcode)",
                    "*.ino;*.flashcode",
                ),
                ("All Files (*.*)", "*.*"),
            ],
            hwnd_owner,
        )
        .map(|p| finish_save(p, content, true))
        .unwrap_or_else(|| empty_save(true, false))
    }

    #[cfg(not(windows))]
    {
        let zenity = Command::new("zenity")
            .args([
                "--file-selection",
                "--save",
                "--confirm-overwrite",
                "--title=Save FlashCode Sketch",
                &format!("--filename={}", default_name),
                "--file-filter=FlashCode & Arduino Sketches (*.ino, *.flashcode) | *.ino *.flashcode",
                "--file-filter=All Files | *",
            ])
            .output();

        if let Ok(output) = zenity {
            return parse_dialog_path(&output)
                .map(|p| finish_save(p, content, true))
                .unwrap_or_else(|| empty_save(true, false));
        }

        let kdialog = Command::new("kdialog")
            .args([
                "--getsavefilename",
                &default_name,
                "*.ino *.flashcode | Arduino & FlashCode Sketches",
            ])
            .output();

        match kdialog {
            Ok(output) => parse_dialog_path(&output)
                .map(|p| finish_save(p, content, false))
                .unwrap_or_else(|| empty_save(true, false)),
            Err(_) => empty_save(false, true),
        }
    }
}
