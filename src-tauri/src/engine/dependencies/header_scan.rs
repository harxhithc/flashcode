use crate::engine::library_scan::{collect_headers_in_dir_with_limits, MAX_LIBRARY_SCAN_FILES};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

fn insert_collected_headers(base_dir: &Path, max_depth: usize, out: &mut HashSet<String>) {
    let mut found = Vec::new();
    collect_headers_in_dir_with_limits(
        base_dir,
        base_dir,
        0,
        max_depth,
        MAX_LIBRARY_SCAN_FILES,
        &mut found,
    );
    for (path, rel) in found {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            out.insert(name.to_ascii_lowercase());
        }
        let rel_norm = rel.to_ascii_lowercase();
        if !rel_norm.is_empty() {
            out.insert(rel_norm);
        }
    }
}

pub(super) fn collect_headers_under_libraries_dir(libraries_dir: &Path, out: &mut HashSet<String>) {
    let Ok(libs) = fs::read_dir(libraries_dir) else {
        return;
    };
    for lib in libs.flatten() {
        let lib_path = lib.path();
        if !lib_path.is_dir() {
            continue;
        }
        // Headers may sit at `<Lib>/<Header.h>` or `<Lib>/src/**/<Header.h>`
        insert_collected_headers(&lib_path, 0, out);
        let src_dir = lib_path.join("src");
        if src_dir.is_dir() {
            insert_collected_headers(&src_dir, 4, out);
        }
    }
}

pub(super) fn collect_installed_core_headers(
    arduino15_roots: &[PathBuf],
    out: &mut HashSet<String>,
) {
    for root in arduino15_roots {
        let packages_dir = root.join("packages");
        let Ok(vendors) = fs::read_dir(&packages_dir) else {
            continue;
        };
        for vendor in vendors.flatten() {
            let hw_dir = vendor.path().join("hardware");
            let Ok(arches) = fs::read_dir(&hw_dir) else {
                continue;
            };
            for arch in arches.flatten() {
                let Ok(versions) = fs::read_dir(arch.path()) else {
                    continue;
                };
                for ver in versions.flatten() {
                    let libs_dir = ver.path().join("libraries");
                    if libs_dir.is_dir() {
                        collect_headers_under_libraries_dir(&libs_dir, out);
                    }
                }
            }
        }
    }
}

pub(super) fn collect_sketch_local_headers(sketch_dir: &Path, out: &mut HashSet<String>) {
    insert_collected_headers(sketch_dir, 3, out);
}
