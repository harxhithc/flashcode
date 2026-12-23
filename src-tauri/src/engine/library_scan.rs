use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) const MAX_LIBRARY_SCAN_DEPTH: usize = 7;
pub(crate) const MAX_LIBRARY_SCAN_FILES: usize = 6_000;

/// Returns true when `path` has a C/C++ header extension (`.h`, `.hpp`, `.hh`, `.hxx`).
///
/// Uses `Path::extension()`, so dotfiles like `.h` and names with trailing whitespace return
/// `false`. Use [`is_header_filename`] when matching raw trimmed filename strings.
pub(crate) fn is_header_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "h" | "hpp" | "hh" | "hxx"
            )
        })
}

/// Returns true when a raw filename string ends with a C/C++ header extension
/// (`.h`, `.hpp`, `.hh`, `.hxx`), ignoring surrounding whitespace and ASCII case.
pub(crate) fn is_header_filename(input: &str) -> bool {
    let lower = input.trim().to_ascii_lowercase();
    lower.ends_with(".h")
        || lower.ends_with(".hpp")
        || lower.ends_with(".hh")
        || lower.ends_with(".hxx")
}

/// Parses `library.properties` inside `dir` into a lowercased key-value map.
///
/// Empty lines, `#` comments, and entries with an empty key are skipped.
pub(crate) fn read_library_properties(dir: &Path) -> BTreeMap<String, String> {
    let mut props = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(dir.join("library.properties")) else {
        return props;
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = trimmed.split_once('=') {
            let key = key.trim().to_ascii_lowercase();
            if !key.is_empty() {
                props.insert(key, value.trim().to_string());
            }
        }
    }
    props
}

/// Recursively collects C/C++ header files under `dir` up to `MAX_LIBRARY_SCAN_DEPTH`
/// and `MAX_LIBRARY_SCAN_FILES`, skipping hidden entries and non-source directories.
pub(crate) fn collect_headers_in_dir(
    lib_root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    collect_headers_in_dir_with_limits(
        lib_root,
        dir,
        depth,
        MAX_LIBRARY_SCAN_DEPTH,
        MAX_LIBRARY_SCAN_FILES,
        out,
    );
}

pub(crate) fn collect_headers_in_dir_with_limits(
    lib_root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    max_files: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > max_depth || out.len() >= max_files {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if p.is_dir() {
            if matches!(
                name.as_str(),
                "examples" | "extras" | "tests" | "test" | ".git"
            ) {
                continue;
            }
            collect_headers_in_dir_with_limits(lib_root, &p, depth + 1, max_depth, max_files, out);
        } else if p.is_file() && is_header_path(&p) {
            let rel = p
                .strip_prefix(lib_root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            out.push((p, rel));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), nanos));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn header_predicates_agree_on_standard_paths() {
        let cases = [
            ("foo.h", true),
            ("foo.hpp", true),
            ("foo.hh", true),
            ("foo.hxx", true),
            ("FOO.H", true),
            ("FOO.HPP", true),
            ("src/nested/Sensor.HxX", true),
            ("README", false),
            ("sketch.ino", false),
            ("main.cpp", false),
            ("lib.c", false),
            ("dir.d/", false),
            ("include/sub/dir", false),
        ];

        for (input, expected) in cases {
            assert_eq!(
                is_header_path(Path::new(input)),
                expected,
                "is_header_path({input:?})"
            );
            assert_eq!(
                is_header_filename(input),
                expected,
                "is_header_filename({input:?})"
            );
        }
    }

    #[test]
    fn header_predicates_preserve_known_edge_differences() {
        // Path::extension() returns None for dotfiles like ".h" and includes trailing spaces.
        assert!(!is_header_path(Path::new(".h")));
        assert!(is_header_filename(".h"));

        assert!(!is_header_path(Path::new("foo.h ")));
        assert!(is_header_filename("foo.h "));
    }

    #[test]
    fn read_library_properties_normalizes_keys_and_skips_invalid_lines() {
        let dir = make_temp_dir("flashcode_libscan_props");
        fs::write(
            dir.join("library.properties"),
            "# comment\n\nName = My Sensor \nVERSION=1.2.3\n=empty_key\nno_equals_line\nSentence=A=B=C\n",
        )
        .expect("write props");

        let props = read_library_properties(&dir);
        assert_eq!(props.get("name").map(String::as_str), Some("My Sensor"));
        assert_eq!(props.get("version").map(String::as_str), Some("1.2.3"));
        assert_eq!(props.get("sentence").map(String::as_str), Some("A=B=C"));
        assert!(!props.contains_key(""));
        assert_eq!(props.len(), 3);

        let missing = make_temp_dir("flashcode_libscan_missing");
        assert!(read_library_properties(&missing).is_empty());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&missing);
    }

    #[test]
    fn collect_headers_in_dir_skips_excluded_dirs_and_normalizes_paths() {
        let root = make_temp_dir("flashcode_libscan_walk");
        fs::create_dir_all(root.join("src").join("sub")).expect("mkdir src/sub");
        fs::create_dir_all(root.join("examples")).expect("mkdir examples");
        fs::create_dir_all(root.join("extras")).expect("mkdir extras");
        fs::create_dir_all(root.join("tests")).expect("mkdir tests");
        fs::create_dir_all(root.join("test")).expect("mkdir test");
        fs::create_dir_all(root.join(".hidden")).expect("mkdir .hidden");

        fs::write(root.join("Root.h"), "").expect("write Root.h");
        fs::write(root.join("src").join("Driver.HPP"), "").expect("write Driver.HPP");
        fs::write(root.join("src").join("sub").join("Leaf.hxx"), "").expect("write Leaf.hxx");
        fs::write(root.join("src").join("impl.cpp"), "").expect("write impl.cpp");
        fs::write(root.join("src").join(".secret.h"), "").expect("write .secret.h");
        fs::write(root.join("examples").join("Demo.h"), "").expect("write examples/Demo.h");
        fs::write(root.join("extras").join("Extra.h"), "").expect("write extras/Extra.h");
        fs::write(root.join("tests").join("Test.h"), "").expect("write tests/Test.h");
        fs::write(root.join("test").join("T.h"), "").expect("write test/T.h");
        fs::write(root.join(".hidden").join("Hid.h"), "").expect("write .hidden/Hid.h");

        let mut out = Vec::new();
        collect_headers_in_dir(&root, &root, 0, &mut out);
        let mut rels: Vec<String> = out.into_iter().map(|(_, rel)| rel).collect();
        rels.sort();
        assert_eq!(rels, vec!["Root.h", "src/Driver.HPP", "src/sub/Leaf.hxx"]);

        let mut shallow = Vec::new();
        collect_headers_in_dir_with_limits(&root, &root, 0, 1, 10, &mut shallow);
        let mut shallow_rels: Vec<String> = shallow.into_iter().map(|(_, rel)| rel).collect();
        shallow_rels.sort();
        assert_eq!(shallow_rels, vec!["Root.h", "src/Driver.HPP"]);

        let _ = fs::remove_dir_all(&root);
    }
}
