use serde::Deserialize;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::{AppHandle, Manager};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StarterLibsManifest {
    libraries: Vec<StarterLibEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StarterLibEntry {
    name: String,
    folder_name: String,
    zip_file: String,
}

fn find_starter_libs_dir(app: Option<&AppHandle>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            candidates.push(res_dir.join("resources").join("starter-libs"));
            candidates.push(res_dir.join("starter-libs"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("resources").join("starter-libs"));
            candidates.push(exe_dir.join("starter-libs"));
        }
    }
    if cfg!(debug_assertions) {
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("starter-libs"),
        );
    }

    candidates
        .into_iter()
        .find(|dir| dir.join("manifest.json").is_file())
}

struct ZipEntryPlan {
    index: usize,
    rel_path: PathBuf,
    is_dir: bool,
}

fn has_unsafe_raw_zip_path(raw_name: &str) -> bool {
    raw_name.starts_with('/')
        || raw_name.contains('\0')
        || raw_name.split('/').any(|part| part == "..")
}

/// Safely extracts a single Arduino library archive into `dest_dir` with Zip-Slip path validation.
pub(super) fn extract_library_zip_safe(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| {
        format!(
            "Failed to open starter library {}: {}",
            zip_path.display(),
            e
        )
    })?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Invalid starter library zip {}: {}", zip_path.display(), e))?;

    if archive.is_empty() {
        return Err(format!(
            "Starter library zip {} is empty",
            zip_path.display()
        ));
    }

    // Single metadata pass validates every entry for Zip-Slip and detects whether all entries
    // share one top-level directory (standard Arduino library archive layout).
    let mut shared_root: Option<String> = None;
    let mut multiple_roots = false;
    let mut entries = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        let entry = archive
            .by_index_raw(i)
            .map_err(|e| format!("Zip read error: {}", e))?;
        let raw_name = entry
            .name()
            .map_err(|e| format!("Zip name error: {}", e))?
            .replace('\\', "/");
        if has_unsafe_raw_zip_path(&raw_name) {
            return Err(format!("Unsafe path in archive {}", zip_path.display()));
        }
        let rel_path = entry
            .enclosed_name()
            .ok_or_else(|| format!("Unsafe path in archive {}", zip_path.display()))?;
        if !multiple_roots {
            if let Some(first) = raw_name.split('/').find(|s| !s.is_empty()) {
                match &shared_root {
                    None => shared_root = Some(first.to_string()),
                    Some(prev) if prev != first => multiple_roots = true,
                    _ => {}
                }
            }
        }
        entries.push(ZipEntryPlan {
            index: i,
            rel_path: rel_path.to_path_buf(),
            is_dir: entry.is_dir(),
        });
    }

    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create library dir {}: {}", dest_dir.display(), e))?;

    for plan in entries {
        let stripped: PathBuf = if !multiple_roots {
            if let Some(root) = &shared_root {
                let mut comps = plan.rel_path.components();
                if let Some(Component::Normal(first)) = comps.next() {
                    if first.to_string_lossy() == root.as_str() {
                        comps.as_path().to_path_buf()
                    } else {
                        plan.rel_path
                    }
                } else {
                    plan.rel_path
                }
            } else {
                plan.rel_path
            }
        } else {
            plan.rel_path
        };

        if stripped.as_os_str().is_empty() {
            continue;
        }
        let target = dest_dir.join(&stripped);
        if plan.is_dir {
            fs::create_dir_all(&target)
                .map_err(|e| format!("Failed creating dir {}: {}", target.display(), e))?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating dir {}: {}", parent.display(), e))?;
            }
            let mut entry = archive
                .by_index(plan.index)
                .map_err(|e| format!("Zip entry error: {}", e))?;
            let out_file = File::create(&target)
                .map_err(|e| format!("Failed creating {}: {}", target.display(), e))?;
            let mut writer = BufWriter::with_capacity(64 * 1024, out_file);
            std::io::copy(&mut entry, &mut writer)
                .map_err(|e| format!("Failed writing {}: {}", target.display(), e))?;
            writer
                .flush()
                .map_err(|e| format!("Failed flushing {}: {}", target.display(), e))?;
        }
    }
    Ok(())
}

/// Seeds curated starter libraries into `~/Arduino/libraries` once (idempotent, never overwrites existing).
pub fn seed_starter_libraries_to(
    starter_dir: &Path,
    libraries_dir: &Path,
    marker_path: &Path,
) -> Result<bool, String> {
    if marker_path.is_file() {
        return Ok(false);
    }
    let manifest_raw = fs::read_to_string(starter_dir.join("manifest.json"))
        .map_err(|e| format!("Failed to read starter-libs manifest: {}", e))?;
    let manifest: StarterLibsManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid starter-libs manifest: {}", e))?;

    fs::create_dir_all(libraries_dir)
        .map_err(|e| format!("Failed to create libraries folder: {}", e))?;

    let pending: Vec<(StarterLibEntry, PathBuf, PathBuf)> = manifest
        .libraries
        .into_iter()
        .filter_map(|lib| {
            let dest_by_folder = libraries_dir.join(&lib.folder_name);
            let dest_by_name = libraries_dir.join(&lib.name);
            if dest_by_folder.exists() || dest_by_name.exists() {
                return None;
            }
            let zip_path = starter_dir.join(&lib.zip_file);
            if !zip_path.is_file() {
                return None;
            }
            Some((lib, zip_path, dest_by_folder))
        })
        .collect();

    if !pending.is_empty() {
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2);
        // Cap boot-time extraction to half the logical cores (max 2) so first paint stays responsive.
        let worker_count = pending.len().min((cpus / 2).clamp(1, 2));
        let next_idx = AtomicUsize::new(0);
        let failed = AtomicBool::new(false);
        let mut first_err: Option<String> = None;

        std::thread::scope(|s| {
            let handles: Vec<_> = (0..worker_count)
                .map(|_| {
                    s.spawn(|| -> Result<(), String> {
                        loop {
                            if failed.load(Ordering::Relaxed) {
                                return Ok(());
                            }
                            let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                            if idx >= pending.len() {
                                return Ok(());
                            }
                            let (lib, zip_path, dest_by_folder) = &pending[idx];
                            let staging = libraries_dir.join(format!(".tmp_{}", lib.folder_name));
                            let _ = fs::remove_dir_all(&staging);
                            if let Err(e) = extract_library_zip_safe(zip_path, &staging) {
                                let _ = fs::remove_dir_all(&staging);
                                failed.store(true, Ordering::Relaxed);
                                return Err(e);
                            }
                            if let Err(e) = crate::engine::platform_fs::rename_with_retry(
                                &staging,
                                dest_by_folder,
                            ) {
                                let _ = fs::remove_dir_all(&staging);
                                failed.store(true, Ordering::Relaxed);
                                return Err(format!(
                                    "Failed to finalize starter library '{}': {}",
                                    lib.folder_name, e
                                ));
                            }
                        }
                    })
                })
                .collect();

            for h in handles {
                match h.join() {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                    Err(_) => {
                        if first_err.is_none() {
                            first_err =
                                Some("Starter library extraction worker panicked".to_string());
                        }
                    }
                }
            }
        });

        if let Some(err) = first_err {
            return Err(err);
        }
        crate::engine::dependencies::DependencyEngine::invalidate_disk_installed_cache();
    }

    if let Some(parent) = marker_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create starter-libs marker directory: {}", e))?;
    }
    fs::write(marker_path, "v2\n")
        .map_err(|e| format!("Failed to write starter-libs completion marker: {}", e))?;
    Ok(true)
}

pub fn seed_starter_libraries(app: Option<&AppHandle>) -> Result<bool, String> {
    let Some(starter_dir) = find_starter_libs_dir(app) else {
        return Ok(false);
    };
    let libraries_dir = crate::engine::platform_fs::resolve_sketchbook_dir().join("libraries");
    let marker_path = super::starter_libs_marker_path();
    seed_starter_libraries_to(&starter_dir, &libraries_dir, &marker_path)
}
