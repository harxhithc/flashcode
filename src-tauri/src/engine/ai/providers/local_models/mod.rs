mod probe;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

use super::endpoints::normalize_base_url;
use probe::probe_local_model_uncached;

const LOCAL_MODEL_CACHE_TTL: Duration = Duration::from_secs(30);
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LocalModelSnapshot {
    pub resolved_model: Option<String>,
    pub all_models: Vec<String>,
    pub context_length: Option<usize>,
    pub supports_vision: Option<bool>,
    pub supports_tools: Option<bool>,
    pub native_probe_unsupported: bool,
}

#[derive(Debug, Clone)]
struct CachedLocalModelEntry {
    snapshot: LocalModelSnapshot,
    fetched_at: Instant,
}

#[derive(Default)]
struct LocalModelCacheState {
    entries: HashMap<String, CachedLocalModelEntry>,
    in_flight: HashMap<String, Arc<Notify>>,
    native_probe_404: HashSet<String>,
}

static LOCAL_MODEL_CACHE: OnceLock<Mutex<LocalModelCacheState>> = OnceLock::new();

fn local_model_cache() -> &'static Mutex<LocalModelCacheState> {
    LOCAL_MODEL_CACHE.get_or_init(|| Mutex::new(LocalModelCacheState::default()))
}

struct InFlightModelProbeGuard {
    key: String,
    notify: Arc<Notify>,
}

impl Drop for InFlightModelProbeGuard {
    fn drop(&mut self) {
        let mut guard = local_model_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(current) = guard.in_flight.get(&self.key) {
            if Arc::ptr_eq(current, &self.notify) {
                guard.in_flight.remove(&self.key);
            }
        }
        drop(guard);
        self.notify.notify_waiters();
    }
}

pub fn invalidate_local_model_cache(base_url: Option<&str>) {
    let mut guard = local_model_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match base_url {
        Some(url) => {
            let key = normalize_base_url(url);
            guard.entries.remove(&key);
        }
        None => {
            guard.entries.clear();
            guard.native_probe_404.clear();
        }
    }
}

pub fn parse_lmstudio_loaded_model(payload: &serde_json::Value) -> Option<String> {
    let list = payload.get("data").and_then(|v| v.as_array())?;
    let mut fallback: Option<String> = None;
    for item in list {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let lower = id.to_ascii_lowercase();
        if lower.contains("embed") {
            if fallback.is_none() {
                fallback = Some(id.to_string());
            }
            continue;
        }
        return Some(id.to_string());
    }
    fallback
}

fn parse_v1_models_snapshot(payload: &serde_json::Value) -> LocalModelSnapshot {
    let mut snap = LocalModelSnapshot::default();
    let Some(list) = payload.get("data").and_then(|v| v.as_array()) else {
        return snap;
    };
    for item in list {
        if let Some(id) = item
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snap.all_models.push(id.to_string());
        }
    }
    snap.resolved_model = parse_lmstudio_loaded_model(payload);
    if let Some(ref resolved) = snap.resolved_model {
        if let Some(item) = list.iter().find(|it| {
            it.get("id").and_then(|v| v.as_str()).map(str::trim) == Some(resolved.as_str())
        }) {
            snap.context_length = item
                .get("max_context_length")
                .or_else(|| item.get("context_length"))
                .and_then(|v| v.as_u64())
                .map(|v| v as usize);
        }
    }
    snap
}
enum LocalModelProbeStep {
    Hit(LocalModelSnapshot),
    Wait(Arc<Notify>),
    Leader {
        notify: Arc<Notify>,
        skip_native: bool,
    },
}

fn begin_local_model_probe(key: &str) -> LocalModelProbeStep {
    let mut guard = local_model_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = guard.entries.get(key) {
        if entry.fetched_at.elapsed() < LOCAL_MODEL_CACHE_TTL {
            return LocalModelProbeStep::Hit(entry.snapshot.clone());
        }
        guard.entries.remove(key);
    }
    if let Some(notify) = guard.in_flight.get(key) {
        return LocalModelProbeStep::Wait(Arc::clone(notify));
    }
    let notify = Arc::new(Notify::new());
    guard.in_flight.insert(key.to_string(), Arc::clone(&notify));
    let skip_native = guard.native_probe_404.contains(key);
    LocalModelProbeStep::Leader {
        notify,
        skip_native,
    }
}

fn finish_local_model_probe_store(key: &str, snap: &LocalModelSnapshot) {
    let mut guard = local_model_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if snap.native_probe_unsupported {
        guard.native_probe_404.insert(key.to_string());
    }
    if snap.resolved_model.is_some() {
        guard.entries.insert(
            key.to_string(),
            CachedLocalModelEntry {
                snapshot: snap.clone(),
                fetched_at: Instant::now(),
            },
        );
    }
}

fn check_local_model_after_wait(key: &str) -> Option<(LocalModelSnapshot, bool)> {
    let guard = local_model_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = guard.entries.get(key) {
        if entry.fetched_at.elapsed() < LOCAL_MODEL_CACHE_TTL {
            return Some((entry.snapshot.clone(), true));
        }
    }
    if !guard.in_flight.contains_key(key) {
        return Some((LocalModelSnapshot::default(), false));
    }
    None
}

/// Resolves the active local model snapshot with 30s TTL caching and singleflight deduplication.
/// Returns `(snapshot, cache_hit)`.
pub async fn resolve_local_model_profile_cached(
    client: &reqwest::Client,
    provider_id: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> (LocalModelSnapshot, bool) {
    let key = normalize_base_url(base_url);
    loop {
        match begin_local_model_probe(&key) {
            LocalModelProbeStep::Hit(snap) => return (snap, true),
            LocalModelProbeStep::Leader {
                notify,
                skip_native,
            } => {
                let _in_flight_guard = InFlightModelProbeGuard {
                    key: key.clone(),
                    notify,
                };
                if let Some(snap) =
                    probe_local_model_uncached(client, provider_id, base_url, api_key, skip_native)
                        .await
                {
                    finish_local_model_probe_store(&key, &snap);
                    return (snap, false);
                }
                return (LocalModelSnapshot::default(), false);
            }
            LocalModelProbeStep::Wait(notify) => {
                notify.notified().await;
                if let Some(result) = check_local_model_after_wait(&key) {
                    return result;
                }
            }
        }
    }
}
