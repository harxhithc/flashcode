//! Normalizes sketch directories before they are handed to `arduino-cli`.
//!
//! `arduino-cli` refuses to compile a sketch unless the containing directory is
//! named after the primary `.ino` file (for example `firmware/firmware.ino`).
//! FlashCode users routinely have projects such as `firmware/main.ino`, which
//! used to fail with the confusing "main file missing from sketch" error.
//!
//! This module builds a stable, cached *sketch view* whose directory matches the
//! primary `.ino` name, mirrors the sketch sources into it, and records path
//! remappings so compiler diagnostics still point at the user's real files.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::engine::platform::resolve_home_dir;
use crate::engine::platform_fs::strip_verbatim_prefix;

use super::resolve_sketch_dir;

static NEXT_VIEW_ID: AtomicU64 = AtomicU64::new(0);

/// Directories that never contain sketch sources and can be huge (build output,
/// VCS metadata, dependency trees). They are skipped while mirroring.
const IGNORED_MIRROR_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".arduino",
    "build",
    "node_modules",
    "target",
    "__pycache__",
];

/// A prepared, `arduino-cli`-safe view of a sketch directory.
#[derive(Debug)]
pub struct SketchLayout {
    /// The user's real sketch directory.
    pub source_dir: PathBuf,
    /// The directory that should be passed to `arduino-cli` (equal to
    /// `source_dir` when no normalization was necessary).
    pub compile_dir: PathBuf,
    /// Ordered `(from, to)` string replacements for compiler output.
    pub remaps: Vec<(String, String)>,
    /// Non-fatal issues worth surfacing in the compiler log.
    pub warnings: Vec<String>,
}

impl SketchLayout {
    /// Rewrites paths from the internal sketch view back to the user's files.
    pub fn remap_output(&self, text: &str) -> String {
        let mut out = text.to_string();
        for (from, to) in &self.remaps {
            if out.contains(from.as_str()) {
                out = out.replace(from.as_str(), to.as_str());
            }
        }
        out
    }
}

/// Resolves the sketch root for any file inside a sketch.
///
/// Active editor files can live in nested folders (`src/foo.cpp`), so simply
/// taking the parent directory would key compile state to the wrong project.
/// Walks up until a directory containing a root-level `.ino` is found.
pub fn resolve_sketch_root(path: &Path) -> PathBuf {
    let start = resolve_sketch_dir(path);
    let mut current = start.as_path();
    loop {
        if has_root_ino(current) {
            return current.to_path_buf();
        }
        match current.parent() {
            Some(parent) => current = parent,
            None => return start,
        }
    }
}

fn has_root_ino(dir: &Path) -> bool {
    fs::read_dir(dir)
        .map(|entries| {
            entries.flatten().any(|entry| {
                let path = entry.path();
                path.is_file() && is_ino(&path)
            })
        })
        .unwrap_or(false)
}

/// Prepares `sketch_path` for `arduino-cli`.
///
/// When the directory name already matches the primary `.ino`, the original
/// directory is returned untouched. Otherwise a stable cached mirror is built
/// under `~/.cache/flashcode/sketch-views/<hash>/<ino-stem>`.
pub fn prepare(sketch_path: &Path) -> Result<SketchLayout, String> {
    let source_dir = resolve_sketch_dir(sketch_path);
    let source_dir = strip_verbatim_prefix(&fs::canonicalize(&source_dir).map_err(|e| {
        format!(
            "Cannot access sketch directory '{}': {}",
            source_dir.display(),
            e
        )
    })?);

    let ino_files = collect_root_ino_files(&source_dir);
    if ino_files.is_empty() {
        return Err(format!(
            "No .ino entry file found in '{}'. A sketch needs a .ino file with setup() and loop() before it can compile.",
            source_dir.display()
        ));
    }

    let primary = select_primary_ino(&source_dir, &ino_files);
    let primary_stem = primary
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("sketch")
        .to_string();

    let mut warnings = Vec::new();
    if ino_files.len() > 1 {
        let names = ino_files
            .iter()
            .filter_map(|p| p.file_name().and_then(|n| n.to_str()))
            .collect::<Vec<_>>()
            .join(", ");
        warnings.push(format!(
            "[Sketch Layout] Multiple .ino files found ({}). Arduino concatenates them, so duplicate setup()/loop() definitions will fail. Using '{}' as the primary entry file.",
            names,
            primary
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("the first .ino")
        ));
        let entry_point_files = ino_files.iter().filter(|p| has_entry_points(p)).count();
        if entry_point_files > 1 {
            warnings.push(
                "[Sketch Layout] More than one .ino defines setup()/loop(). Keep a single .ino entry point and move helpers into .h/.cpp files to avoid duplicate-symbol errors."
                    .to_string(),
            );
        }
    }

    let dir_name = source_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if dir_name == primary_stem {
        return Ok(SketchLayout {
            source_dir: source_dir.clone(),
            compile_dir: source_dir,
            remaps: Vec::new(),
            warnings,
        });
    }

    let view_root = sketch_view_root(&source_dir, &primary_stem);
    let compile_dir = view_root.join(&primary_stem);
    mirror_into_place(&source_dir, &compile_dir)?;

    let from = compile_dir.to_string_lossy().to_string();
    let to = source_dir.to_string_lossy().to_string();
    let mut remaps = vec![(from.clone(), to.clone())];
    // Compiler databases and JSON tooling escape Windows backslashes, and some
    // tools emit forward slashes. Cover every representation so diagnostics
    // always map back to the user's real files.
    let from_json = from.replace('\\', "\\\\");
    let to_json = to.replace('\\', "\\\\");
    if from_json != from {
        remaps.push((from_json, to_json));
    }
    let from_fwd = from.replace('\\', "/");
    let to_fwd = to.replace('\\', "/");
    if from_fwd != from {
        remaps.push((from_fwd, to_fwd));
    }

    Ok(SketchLayout {
        source_dir,
        compile_dir,
        remaps,
        warnings,
    })
}

fn sketch_view_root(source_dir: &Path, primary_stem: &str) -> PathBuf {
    let mut hasher = DefaultHasher::new();
    crate::engine::platform_fs::normalize_path_key(source_dir).hash(&mut hasher);
    primary_stem.hash(&mut hasher);
    let hash = format!("{:016x}", hasher.finish());
    PathBuf::from(resolve_home_dir())
        .join(".cache")
        .join("flashcode")
        .join("sketch-views")
        .join(hash)
}

fn is_ino(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ino"))
}

fn collect_root_ino_files(dir: &Path) -> Vec<PathBuf> {
    let mut inos = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() && is_ino(&path) {
                inos.push(path);
            }
        }
    }
    inos.sort();
    inos
}

fn select_primary_ino(dir: &Path, ino_files: &[PathBuf]) -> PathBuf {
    if let Some(matching) = ino_files.iter().find(|p| {
        p.file_stem()
            .and_then(|s| s.to_str())
            .zip(dir.file_name().and_then(|n| n.to_str()))
            .is_some_and(|(stem, dir_name)| stem == dir_name)
    }) {
        return matching.clone();
    }
    if ino_files.len() == 1 {
        return ino_files[0].clone();
    }
    if let Some(with_entry_points) = ino_files.iter().find(|p| has_entry_points(p)) {
        return with_entry_points.clone();
    }
    ino_files[0].clone()
}

fn has_entry_points(path: &Path) -> bool {
    let Ok(content) = fs::read_to_string(path) else {
        return false;
    };
    content.contains("setup(") && content.contains("loop(")
}

/// Mirrors `source` into `target`. Uses an atomic temp-sibling rename on first
/// creation and an in-place diff sync on subsequent runs to preserve mtimes.
fn mirror_into_place(source: &Path, target: &Path) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Invalid sketch view path '{}'", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Sketch view dir '{}': {}", parent.display(), e))?;
    if target.is_dir() && !fs::symlink_metadata(target).is_ok_and(|m| m.file_type().is_symlink()) {
        return sync_tree(source, target, source);
    }
    let tmp = parent.join(format!(
        ".tmp-{}-{}",
        std::process::id(),
        NEXT_VIEW_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| format!("Sketch view '{}': {}", tmp.display(), e))?;
    if let Err(e) = sync_tree(source, &tmp, source) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }
    if target.exists() || fs::symlink_metadata(target).is_ok() {
        let res = if target.is_dir() {
            fs::remove_dir_all(target)
        } else {
            fs::remove_file(target)
        };
        res.map_err(|e| format!("Refresh sketch view '{}': {}", target.display(), e))?;
    }
    fs::rename(&tmp, target).map_err(|e| {
        let _ = fs::remove_dir_all(&tmp);
        format!("Activate sketch view '{}': {}", target.display(), e)
    })
}

fn files_have_same_bytes(src: &Path, dst: &Path) -> bool {
    let (Ok(mut a), Ok(mut b)) = (fs::File::open(src), fs::File::open(dst)) else {
        return false;
    };
    let (mut buf_a, mut buf_b) = ([0u8; 8192], [0u8; 8192]);
    loop {
        let (Ok(na), Ok(nb)) = (a.read(&mut buf_a), b.read(&mut buf_b)) else {
            return false;
        };
        if na != nb || buf_a[..na] != buf_b[..nb] {
            return false;
        }
        if na == 0 {
            return true;
        }
    }
}

fn copy_file_if_changed(src: &Path, dst: &Path) -> Result<(), String> {
    if let (Ok(src_meta), Ok(dst_meta)) = (fs::metadata(src), fs::symlink_metadata(dst)) {
        if dst_meta.file_type().is_file()
            && src_meta.len() == dst_meta.len()
            && files_have_same_bytes(src, dst)
        {
            return Ok(());
        }
    }
    let parent = dst
        .parent()
        .ok_or_else(|| format!("Invalid path '{}'", dst.display()))?;
    let tmp = parent.join(format!(
        ".fc-tmp-{}-{}",
        std::process::id(),
        NEXT_VIEW_ID.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(e) = fs::copy(src, &tmp) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to mirror '{}': {}", src.display(), e));
    }
    crate::engine::platform_fs::rename_with_retry(&tmp, dst).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to activate '{}': {}", dst.display(), e)
    })
}

fn ensure_real_dir(path: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.file_type().is_dir() {
            fs::remove_file(path)
                .map_err(|e| format!("Failed to replace '{}': {}", path.display(), e))?;
        }
    }
    fs::create_dir_all(path).map_err(|e| format!("Failed to create '{}': {}", path.display(), e))
}

fn sync_tree(source: &Path, target: &Path, source_root: &Path) -> Result<(), String> {
    let entries = fs::read_dir(source).map_err(|e| {
        format!(
            "Failed to read sketch directory '{}': {}",
            source.display(),
            e
        )
    })?;
    let mut desired: HashSet<OsString> = HashSet::new();

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let from = entry.path();
        let to = target.join(&file_name);
        let Ok(file_type) = entry.file_type() else {
            continue;
        };

        if file_type.is_symlink() {
            // Only follow symlinks that stay inside the sketch. Anything else
            // could smuggle unrelated files into the compiler's view.
            let Ok(resolved) = fs::canonicalize(&from) else {
                continue;
            };
            if !resolved.starts_with(source_root) {
                continue;
            }
            if resolved.is_dir() {
                desired.insert(file_name);
                ensure_real_dir(&to)?;
                sync_tree(&resolved, &to, source_root)?;
            } else if resolved.is_file() {
                desired.insert(file_name);
                copy_file_if_changed(&resolved, &to)?;
            }
        } else if file_type.is_dir() {
            if IGNORED_MIRROR_DIRS.contains(&name.as_ref()) {
                continue;
            }
            desired.insert(file_name);
            ensure_real_dir(&to)?;
            sync_tree(&from, &to, source_root)?;
        } else if file_type.is_file() {
            desired.insert(file_name);
            copy_file_if_changed(&from, &to)?;
        }
    }

    if let Ok(existing_entries) = fs::read_dir(target) {
        for entry in existing_entries.flatten() {
            let name = entry.file_name();
            if desired.contains(&name) {
                continue;
            }
            let p = entry.path();
            if entry
                .file_type()
                .is_ok_and(|ft| ft.is_dir() && !ft.is_symlink())
            {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "fc_sketch_layout_{}_{}_{}",
            tag,
            std::process::id(),
            NEXT_VIEW_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn matching_folder_name_needs_no_mirror() {
        let root = scratch_dir("match");
        let dir = root.join("blink");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("blink.ino"), "void setup(){} void loop(){}").unwrap();

        let layout = prepare(&dir).unwrap();
        assert_eq!(
            layout.source_dir,
            strip_verbatim_prefix(&fs::canonicalize(&dir).unwrap())
        );
        assert_eq!(layout.compile_dir, layout.source_dir);
        assert!(layout.remaps.is_empty());
        assert!(layout.warnings.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mismatched_folder_name_builds_mirror_and_remaps() {
        let dir = scratch_dir("mismatch").join("firmware");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("main.ino"),
            "#include \"sensor.h\"\nvoid setup(){} void loop(){}",
        )
        .unwrap();
        fs::write(dir.join("sensor.h"), "int read_sensor();").unwrap();
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src").join("sensor.cpp"),
            "int read_sensor(){return 0;}",
        )
        .unwrap();

        let layout = prepare(&dir).unwrap();
        assert_ne!(layout.compile_dir, layout.source_dir);
        assert_eq!(
            layout.compile_dir.file_name().and_then(|n| n.to_str()),
            Some("main")
        );
        assert!(layout.compile_dir.join("main.ino").is_file());
        assert!(layout.compile_dir.join("sensor.h").is_file());
        assert!(layout.compile_dir.join("src").join("sensor.cpp").is_file());

        let fake_log = format!(
            "{}:3: error: expected ';'",
            layout.compile_dir.join("main.ino").display()
        );
        let remapped = layout.remap_output(&fake_log);
        assert!(remapped.starts_with(&format!("{}", layout.source_dir.display())));
        assert!(remapped.contains("main.ino:3"));

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(layout.compile_dir.parent().unwrap());
    }

    #[test]
    fn multiple_ino_files_warn_and_prefer_entry_point() {
        let dir = scratch_dir("multi");
        fs::write(dir.join("aaa.ino"), "// helpers only\n").unwrap();
        fs::write(dir.join("zzz.ino"), "void setup(){} void loop(){}").unwrap();

        let layout = prepare(&dir).unwrap();
        assert!(!layout.warnings.is_empty());
        assert_eq!(
            layout.compile_dir.file_name().and_then(|n| n.to_str()),
            Some("zzz")
        );
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(layout.compile_dir.parent().unwrap());
    }

    #[test]
    fn accepts_a_ino_file_path_and_uses_its_parent() {
        let root = scratch_dir("file_path");
        let dir = root.join("firmware");
        fs::create_dir_all(&dir).unwrap();
        let ino = dir.join("main.ino");
        fs::write(&ino, "void setup(){} void loop(){}").unwrap();

        let layout = prepare(&ino).unwrap();
        assert_eq!(
            layout.source_dir,
            strip_verbatim_prefix(&fs::canonicalize(&dir).unwrap())
        );
        assert_eq!(
            layout.compile_dir.file_name().and_then(|n| n.to_str()),
            Some("main")
        );
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(layout.compile_dir.parent().unwrap());
    }

    #[test]
    fn sketch_root_walks_up_from_nested_source_files() {
        let base = scratch_dir("root_walk");
        let root = base.join("firmware");
        let nested = root.join("src").join("deep");
        fs::create_dir_all(&nested).unwrap();
        fs::write(root.join("main.ino"), "void setup(){} void loop(){}").unwrap();
        let nested_file = nested.join("sensor.cpp");
        fs::write(&nested_file, "int x;").unwrap();

        let canonical_root = fs::canonicalize(&root).unwrap();
        assert_eq!(
            fs::canonicalize(resolve_sketch_root(&nested_file)).unwrap(),
            canonical_root
        );
        assert_eq!(
            fs::canonicalize(resolve_sketch_root(&root.join("main.ino"))).unwrap(),
            canonical_root
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn missing_ino_is_a_clear_error() {
        let dir = scratch_dir("empty");
        fs::write(dir.join("README.md"), "nothing here").unwrap();
        let err = prepare(&dir).unwrap_err();
        assert!(err.contains("No .ino entry file"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mirror_skips_symlinks_that_escape_the_sketch() {
        let dir = scratch_dir("symlink");
        let outside = scratch_dir("outside");
        fs::write(outside.join("secret.ino"), "void setup(){} void loop(){}").unwrap();
        fs::write(dir.join("main.ino"), "void setup(){} void loop(){}").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("secret.ino"), dir.join("leak.h")).unwrap();

        let layout = prepare(&dir).unwrap();
        assert!(!layout.compile_dir.join("leak.h").exists());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&outside);
        let _ = fs::remove_dir_all(layout.compile_dir.parent().unwrap());
    }

    #[test]
    fn mirror_preserves_mtime_for_unchanged_files_and_removes_stale() {
        let dir = scratch_dir("mtime_sync").join("firmware");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("main.ino"), "void setup(){} void loop(){}").unwrap();
        fs::write(dir.join("keep.h"), "int keep = 1;").unwrap();
        fs::write(dir.join("stale.cpp"), "int stale = 2;").unwrap();

        let first = prepare(&dir).unwrap();
        let (keep_dst, stale_dst) = (
            first.compile_dir.join("keep.h"),
            first.compile_dir.join("stale.cpp"),
        );
        assert!(keep_dst.is_file() && stale_dst.is_file());
        let keep_mtime = fs::metadata(&keep_dst).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::remove_file(dir.join("stale.cpp")).unwrap();
        let second = prepare(&dir).unwrap();
        assert_eq!(second.compile_dir, first.compile_dir);
        assert_eq!(
            fs::metadata(&keep_dst).unwrap().modified().unwrap(),
            keep_mtime
        );
        assert!(!stale_dst.exists());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(first.compile_dir.parent().unwrap());
    }
}
