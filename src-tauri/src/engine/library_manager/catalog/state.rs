use super::super::mutations::update_library_index;
use super::super::{
    ArduinoLibrary, CachedCatalog, CatalogEntry, LibraryCatalogState, LibrarySearchResult,
    CATALOG_TTL, DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT,
};
use super::disk_cache::load_catalog_entries_from_library_index;
use super::installed::{has_library_index, load_installed_libraries};
use super::parsers::parse_catalog_entries_json;
use super::query::{query_indexed_paginated, LibraryQuery};
use crate::engine::dependencies::DependencyEngine;
use crate::engine::http::load_policy_async;
use crate::engine::perf_trace;
use crate::engine::platform::resolve_arduino_cli;
use crate::engine::process::{run_captured, ProcessSpec};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

const CLI_SEARCH_MAX_BYTES: usize = 64 * 1024 * 1024;

fn build_by_name_map(entries: &[CatalogEntry]) -> HashMap<String, usize> {
    entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect()
}

pub(crate) async fn fetch_cli_search_entries(query: Option<&str>) -> Vec<CatalogEntry> {
    let cli = resolve_arduino_cli();
    let mut args = vec!["lib", "search"];
    if let Some(q) = query {
        args.push(q);
    }
    args.extend(["--omit-releases-details", "--format", "json"]);

    let mut entries = match run_captured(
        ProcessSpec::arduino_cli(&cli)
            .args(&args)
            .max_bytes(Some(CLI_SEARCH_MAX_BYTES))
            .timeout(Duration::from_secs(60)),
    )
    .await
    {
        Ok(out) if out.success && !out.truncated => parse_catalog_entries_json(&out.stdout),
        _ => Vec::new(),
    };

    if entries.is_empty() && query.is_none() && !load_policy_async().await.air_gapped_mode {
        update_library_index().await;
        if let Ok(out) = run_captured(
            ProcessSpec::arduino_cli(&cli)
                .args(&args)
                .max_bytes(Some(CLI_SEARCH_MAX_BYTES))
                .timeout(Duration::from_secs(60)),
        )
        .await
        {
            if out.success && !out.truncated {
                entries = parse_catalog_entries_json(&out.stdout);
            }
        }
    }
    entries
}

async fn evict_catalog_if_expired(
    state: &LibraryCatalogState,
    expected_fetched_at: Instant,
    ttl: Duration,
) -> bool {
    let mut guard = state.catalog_cache.lock().await;
    if guard
        .as_ref()
        .is_some_and(|c| c.fetched_at == expected_fetched_at && c.fetched_at.elapsed() >= ttl)
    {
        *guard = None;
        return true;
    }
    false
}

fn schedule_catalog_eviction(state: &Arc<LibraryCatalogState>, fetched_at: Instant) {
    let weak = Arc::downgrade(state);
    tokio::spawn(async move {
        tokio::time::sleep(CATALOG_TTL).await;
        if let Some(st) = weak.upgrade() {
            evict_catalog_if_expired(&st, fetched_at, CATALOG_TTL).await;
        }
    });
}

async fn ensure_catalog_warm(state: &Arc<LibraryCatalogState>, force_refresh: bool) {
    let _refresh_guard = state.catalog_refresh_lock.lock().await;

    if !force_refresh {
        let guard = state.catalog_cache.lock().await;
        if let Some(cached) = guard.as_ref() {
            if cached.fetched_at.elapsed() < CATALOG_TTL && !cached.entries.is_empty() {
                return;
            }
        }
    }

    let air_gapped = load_policy_async().await.air_gapped_mode;

    if force_refresh && !air_gapped {
        update_library_index().await;
    }

    // Prefer fast direct parsing of local `library_index.json` (zero subprocess overhead,
    // no stdout size limit, and works offline/air-gapped whenever an index exists on disk).
    let mut entries = tokio::task::spawn_blocking(load_catalog_entries_from_library_index)
        .await
        .unwrap_or_default();

    if entries.is_empty() && !air_gapped {
        entries = fetch_cli_search_entries(None).await;
    }

    if entries.is_empty() {
        return;
    }

    let by_name = build_by_name_map(&entries);
    let fetched_at = Instant::now();
    {
        let mut guard = state.catalog_cache.lock().await;
        *guard = Some(CachedCatalog {
            entries,
            by_name,
            fetched_at,
        });
    }
    schedule_catalog_eviction(state, fetched_at);
}

/// Background catalog warm-up invoked on startup so Library Manager opens instantaneously.
pub async fn prewarm_catalog(state: Arc<LibraryCatalogState>) {
    let inst_t0 = perf_trace::now();
    let installed = load_installed_libraries(&state, false).await;
    perf_trace::finish(
        inst_t0,
        "catalog.prewarm_installed",
        "startup",
        json!({ "count": installed.len() }),
    );
    let has_index = tokio::task::spawn_blocking(has_library_index)
        .await
        .unwrap_or(false);
    if !has_index {
        return;
    }
    {
        let mut started = state.prewarm_started.lock().await;
        if *started {
            return;
        }
        *started = true;
    }
    ensure_catalog_warm(&state, false).await;
}

pub async fn search_libraries(
    state: &Arc<LibraryCatalogState>,
    query: String,
    category: String,
    installed_only: bool,
    force_refresh: bool,
    offset: usize,
    limit: usize,
) -> LibrarySearchResult {
    let clamped_limit = if limit == 0 {
        DEFAULT_PAGE_LIMIT
    } else {
        limit.clamp(1, MAX_PAGE_LIMIT)
    };
    let installed = load_installed_libraries(state, force_refresh).await;

    if installed_only {
        // Return installed libraries immediately without blocking on a cold 60 MB index parse;
        // enrich metadata and update flags whenever the catalog cache is already warm.
        let req = LibraryQuery {
            query: &query,
            category: &category,
            installed_only: true,
            offset,
            limit: clamped_limit,
        };
        let guard = state.catalog_cache.lock().await;
        let (entries, by_name) = match guard.as_ref() {
            Some(c) => (c.entries.as_slice(), &c.by_name),
            None => {
                let empty_map = HashMap::new();
                return query_indexed_paginated(&[], &empty_map, &installed, req);
            }
        };
        return query_indexed_paginated(entries, by_name, &installed, req);
    }

    let req = LibraryQuery {
        query: &query,
        category: &category,
        installed_only: false,
        offset,
        limit: clamped_limit,
    };

    let air_gapped = load_policy_async().await.air_gapped_mode;

    if !force_refresh && !query.trim().is_empty() {
        let is_warm = {
            let guard = state.catalog_cache.lock().await;
            guard
                .as_ref()
                .is_some_and(|c| c.fetched_at.elapsed() < CATALOG_TTL && !c.entries.is_empty())
        };
        if !is_warm && !air_gapped {
            let has_disk_index = tokio::task::spawn_blocking(has_library_index)
                .await
                .unwrap_or(false);
            if !has_disk_index {
                let bg_state = Arc::clone(state);
                tokio::spawn(async move {
                    ensure_catalog_warm(&bg_state, false).await;
                });
                let trimmed_q = query.trim();
                let cli_q = DependencyEngine::resolve_library_name_for_install(trimmed_q)
                    .unwrap_or_else(|| trimmed_q.to_string());
                let entries = fetch_cli_search_entries(Some(&cli_q)).await;
                let by_name = build_by_name_map(&entries);
                return query_indexed_paginated(&entries, &by_name, &installed, req);
            }
        }
    }

    ensure_catalog_warm(state, force_refresh).await;
    let guard = state.catalog_cache.lock().await;
    match guard.as_ref() {
        Some(cached) if !cached.entries.is_empty() => {
            query_indexed_paginated(&cached.entries, &cached.by_name, &installed, req)
        }
        _ => {
            // If the remote catalog index is unavailable (e.g., offline without cached index),
            // surface matching installed libraries cleanly while marking catalog_available = false.
            let empty_map = HashMap::new();
            let fallback_req = LibraryQuery {
                installed_only: true,
                ..req
            };
            query_indexed_paginated(&[], &empty_map, &installed, fallback_req)
        }
    }
}

pub async fn get_installed_libraries(state: &LibraryCatalogState) -> Vec<ArduinoLibrary> {
    load_installed_libraries(state, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn evict_catalog_if_expired_checks_generation_and_ttl() {
        let state = LibraryCatalogState::new();
        let fetched_at = Instant::now();
        {
            let mut guard = state.catalog_cache.lock().await;
            *guard = Some(CachedCatalog {
                entries: Vec::new(),
                by_name: HashMap::new(),
                fetched_at,
            });
        }
        assert!(!evict_catalog_if_expired(&state, fetched_at, Duration::from_secs(60)).await);
        assert!(
            !evict_catalog_if_expired(&state, fetched_at + Duration::from_secs(1), Duration::ZERO)
                .await
        );
        assert!(state.catalog_cache.lock().await.is_some());
        assert!(evict_catalog_if_expired(&state, fetched_at, Duration::ZERO).await);
        assert!(state.catalog_cache.lock().await.is_none());
    }
}
