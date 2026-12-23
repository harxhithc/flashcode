use super::super::{ArduinoLibrary, CachedInstalled, LibraryCatalogState, INSTALLED_TTL};
use super::disk_cache::find_library_index_path;
use super::parsers::parse_installed_libraries_json;
use crate::engine::dependencies::{DependencyEngine, InstalledDirsFingerprint, InstalledLibrary};
use crate::engine::platform::resolve_arduino_cli;
use crate::engine::process::{run_captured, ProcessSpec};
use std::path::PathBuf;
use std::time::{Duration, Instant};

fn to_arduino_libraries(libs: Vec<(InstalledLibrary, PathBuf)>) -> Vec<ArduinoLibrary> {
    libs.into_iter()
        .map(|(lib, path)| ArduinoLibrary {
            name: lib.name,
            author: String::new(),
            maintainer: None,
            sentence: String::new(),
            paragraph: None,
            website: None,
            category: "Uncategorized".into(),
            latest_version: lib.version.clone(),
            available_versions: if lib.version.is_empty() {
                Vec::new()
            } else {
                vec![lib.version.clone()]
            },
            is_installed: true,
            has_update: Some(false),
            installed_version: Some(lib.version),
            install_dir: Some(path.to_string_lossy().into_owned()),
        })
        .collect()
}

pub(crate) fn has_library_index() -> bool {
    find_library_index_path().is_some()
}

async fn store_installed_cache(
    state: &LibraryCatalogState,
    dirs_fp: InstalledDirsFingerprint,
    items: Vec<ArduinoLibrary>,
) -> Vec<ArduinoLibrary> {
    let mut guard = state.installed_cache.lock().await;
    *guard = Some(CachedInstalled {
        items: items.clone(),
        dirs_fp,
        fetched_at: Instant::now(),
    });
    items
}

async fn load_disk_installed_async() -> (InstalledDirsFingerprint, Vec<ArduinoLibrary>) {
    tokio::task::spawn_blocking(|| {
        let (fp, libs) = DependencyEngine::list_installed_with_paths_cached();
        (fp, to_arduino_libraries(libs))
    })
    .await
    .unwrap_or_default()
}

pub(super) async fn load_installed_libraries(
    state: &LibraryCatalogState,
    force_refresh: bool,
) -> Vec<ArduinoLibrary> {
    if !force_refresh {
        let maybe_cached = {
            let guard = state.installed_cache.lock().await;
            guard
                .as_ref()
                .filter(|c| c.fetched_at.elapsed() < INSTALLED_TTL)
                .map(|c| (c.dirs_fp.clone(), c.items.clone()))
        };
        if let Some((cached_fp, cached_items)) = maybe_cached {
            let current_fp =
                tokio::task::spawn_blocking(DependencyEngine::installed_dirs_fingerprint)
                    .await
                    .unwrap_or_default();
            if current_fp == cached_fp {
                return cached_items;
            }
        }

        let (dirs_fp, items) = load_disk_installed_async().await;
        return store_installed_cache(state, dirs_fp, items).await;
    }

    DependencyEngine::invalidate_disk_installed_cache();
    let has_index = tokio::task::spawn_blocking(has_library_index)
        .await
        .unwrap_or(false);
    if !has_index {
        let (dirs_fp, items) = load_disk_installed_async().await;
        return store_installed_cache(state, dirs_fp, items).await;
    }

    let cli = resolve_arduino_cli();
    let (dirs_fp, items) = match run_captured(
        ProcessSpec::arduino_cli(&cli)
            .args(["lib", "list", "--format", "json"])
            .timeout(Duration::from_secs(5)),
    )
    .await
    {
        Ok(out) if out.success => {
            let fp = tokio::task::spawn_blocking(DependencyEngine::installed_dirs_fingerprint)
                .await
                .unwrap_or_default();
            (fp, parse_installed_libraries_json(&out.stdout))
        }
        _ => load_disk_installed_async().await,
    };

    store_installed_cache(state, dirs_fp, items).await
}
