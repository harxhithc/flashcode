use super::{normalize_token, strip_header_ext};
use crate::engine::perf_trace;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::UNIX_EPOCH;

const POPULAR_LIBRARY_COUNT: usize = 20;
const REGISTRY_INDEX_CACHE_VERSION: u32 = 1;

const POPULAR_REGISTRY_NAMES: &[&str] = &[
    "arduinojson",
    "pubsubclient",
    "adafruit neopixel",
    "adafruit ssd1306",
    "adafruit gfx library",
    "dht sensor library",
    "liquidcrystal i2c",
    "esp32servo",
    "mfrc522",
    "onewire",
    "dallastemperature",
    "fastled",
    "wifimanager",
    "u8g2",
    "tft_espi",
    "rtclib",
    "hx711 arduino library",
    "accelstepper",
    "tinygpsplus",
    "asynctcp",
    "radiolib",
    "lora",
    "nimble-arduino",
    "onebutton",
    "bounce2",
    "irremote",
];

pub(crate) fn is_popular_library_name(name_lower: &str) -> bool {
    POPULAR_REGISTRY_NAMES[..POPULAR_LIBRARY_COUNT].contains(&name_lower)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryIndexFileMeta {
    pub(crate) index_path: String,
    pub(crate) index_mtime_secs: u64,
    pub(crate) index_mtime_nanos: u32,
    pub(crate) index_len: u64,
}

impl LibraryIndexFileMeta {
    pub(crate) fn from_path(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() {
            return None;
        }
        let (index_mtime_secs, index_mtime_nanos) = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| (d.as_secs(), d.subsec_nanos()))
            .unwrap_or((0, 0));
        Some(Self {
            index_path: path.to_string_lossy().replace('\\', "/"),
            index_mtime_secs,
            index_mtime_nanos,
            index_len: meta.len(),
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegistryIndexDiskEntry {
    pub(crate) name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) provides_includes: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegistryIndexDiskFile {
    pub(crate) version: u32,
    #[serde(flatten)]
    pub(crate) meta: LibraryIndexFileMeta,
    pub(crate) entries: Vec<RegistryIndexDiskEntry>,
}

impl RegistryIndexDiskFile {
    pub(crate) fn new(meta: LibraryIndexFileMeta, entries: Vec<RegistryIndexDiskEntry>) -> Self {
        Self {
            version: REGISTRY_INDEX_CACHE_VERSION,
            meta,
            entries,
        }
    }
}

#[derive(Debug, Deserialize)]
struct RawIndexFile {
    #[serde(default)]
    libraries: Vec<RawIndexLib>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawIndexLib {
    name: String,
    #[serde(default)]
    provides_includes: Option<Vec<String>>,
}

#[derive(Debug)]
pub(crate) struct RegistryIndex {
    pub(super) names: Vec<String>,
    pub(super) exact_lower: HashMap<String, usize>,
    token_map: HashMap<String, Vec<usize>>,
    provides_includes: HashMap<String, Vec<usize>>,
    popular_flags: Vec<bool>,
}

impl RegistryIndex {
    pub(crate) fn from_pairs<'a>(
        entries: impl IntoIterator<Item = (&'a str, &'a [String])>,
    ) -> Self {
        let mut names = Vec::new();
        let mut exact_lower: HashMap<String, usize> = HashMap::new();
        let mut token_map: HashMap<String, Vec<usize>> = HashMap::new();
        let mut provides_map: HashMap<String, Vec<usize>> = HashMap::new();
        let mut popular_flags = Vec::new();

        for (raw_name, includes) in entries {
            let clean_name = raw_name.trim();
            if clean_name.is_empty() {
                continue;
            }
            let lower = clean_name.to_ascii_lowercase();
            let idx = if let Some(&existing) = exact_lower.get(&lower) {
                existing
            } else {
                let new_idx = names.len();
                names.push(clean_name.to_string());
                exact_lower.insert(lower.clone(), new_idx);
                popular_flags.push(POPULAR_REGISTRY_NAMES.contains(&lower.as_str()));
                let tok = normalize_token(clean_name);
                if !tok.is_empty() {
                    token_map.entry(tok).or_default().push(new_idx);
                }
                new_idx
            };

            for inc in includes {
                let norm_inc = inc.trim().replace('\\', "/");
                if norm_inc.is_empty() {
                    continue;
                }
                let inc_lower = norm_inc.to_ascii_lowercase();
                let list = provides_map.entry(inc_lower.clone()).or_default();
                if !list.contains(&idx) {
                    list.push(idx);
                }
                if let Some(base) = Path::new(&inc_lower).file_name().and_then(|n| n.to_str()) {
                    if base != inc_lower {
                        let base_list = provides_map.entry(base.to_string()).or_default();
                        if !base_list.contains(&idx) {
                            base_list.push(idx);
                        }
                    }
                }
            }
        }

        Self {
            names,
            exact_lower,
            token_map,
            provides_includes: provides_map,
            popular_flags,
        }
    }

    pub(crate) fn from_disk_entries(entries: &[RegistryIndexDiskEntry]) -> Self {
        Self::from_pairs(
            entries
                .iter()
                .map(|e| (e.name.as_str(), e.provides_includes.as_slice())),
        )
    }

    fn from_raw_libs(libs: &[RawIndexLib]) -> Self {
        Self::from_pairs(libs.iter().map(|l| {
            (
                l.name.as_str(),
                l.provides_includes.as_deref().unwrap_or(&[]),
            )
        }))
    }

    fn pick_best_candidate(&self, candidates: &[usize], target_token: &str) -> Option<&str> {
        let best_idx = candidates.iter().copied().min_by_key(|&idx| {
            let name = &self.names[idx];
            let cand_tok = normalize_token(name);
            let exact_tok = u8::from(cand_tok != target_token);
            let prefix_or_contains = u8::from(
                target_token.is_empty()
                    || (!cand_tok.contains(target_token) && !target_token.contains(&cand_tok)),
            );
            let popular_penalty = u8::from(!self.popular_flags[idx]);
            (
                exact_tok,
                prefix_or_contains,
                popular_penalty,
                name.len(),
                idx,
            )
        })?;
        Some(&self.names[best_idx])
    }

    pub(crate) fn resolve_exact_or_token(&self, query: &str) -> Option<&str> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();
        if let Some(&idx) = self.exact_lower.get(&lower) {
            return Some(&self.names[idx]);
        }
        let tok = normalize_token(trimmed);
        if !tok.is_empty() {
            if let Some(cands) = self.token_map.get(&tok) {
                return self.pick_best_candidate(cands, &tok);
            }
        }
        None
    }

    pub(crate) fn resolve_by_include(&self, header: &str) -> Option<&str> {
        let norm = header.trim().replace('\\', "/").to_ascii_lowercase();
        if norm.is_empty() {
            return None;
        }
        let base = Path::new(&norm)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&norm);
        let stem_tok = normalize_token(strip_header_ext(base));

        if let Some(cands) = self.provides_includes.get(&norm) {
            if let Some(best) = self.pick_best_candidate(cands, &stem_tok) {
                return Some(best);
            }
        }
        if base != norm {
            if let Some(cands) = self.provides_includes.get(base) {
                if let Some(best) = self.pick_best_candidate(cands, &stem_tok) {
                    return Some(best);
                }
            }
        }
        None
    }
}

#[derive(Clone)]
struct CachedRegistryEntry {
    meta: LibraryIndexFileMeta,
    index: Arc<RegistryIndex>,
}

// Lock ordering invariant: always acquire INDEX_REBUILD_LOCK before REGISTRY_INDEX_CACHE.
pub(crate) static INDEX_REBUILD_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static REGISTRY_INDEX_CACHE: LazyLock<Mutex<HashMap<PathBuf, CachedRegistryEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn registry_index_cache_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join("registry_index_v1.json")
}

pub(crate) fn store_registry_index_in_mem(
    index_path: &Path,
    meta: &LibraryIndexFileMeta,
    index: Arc<RegistryIndex>,
) {
    if let Ok(mut guard) = REGISTRY_INDEX_CACHE.lock() {
        guard.insert(
            index_path.to_path_buf(),
            CachedRegistryEntry {
                meta: meta.clone(),
                index,
            },
        );
    }
}

fn get_registry_index_from_mem(
    index_path: &Path,
    meta: &LibraryIndexFileMeta,
) -> Option<Arc<RegistryIndex>> {
    let guard = REGISTRY_INDEX_CACHE.lock().ok()?;
    let cached = guard.get(index_path)?;
    if &cached.meta == meta {
        Some(Arc::clone(&cached.index))
    } else {
        None
    }
}

#[cfg(test)]
pub(crate) fn evict_registry_mem_cache(index_path: &Path) {
    if let Ok(mut guard) = REGISTRY_INDEX_CACHE.lock() {
        guard.remove(index_path);
    }
}

fn read_disk_registry_cache(
    cache_dir: &Path,
    expected_meta: &LibraryIndexFileMeta,
) -> Option<Arc<RegistryIndex>> {
    let file = File::open(registry_index_cache_path(cache_dir)).ok()?;
    let cached: RegistryIndexDiskFile = serde_json::from_reader(BufReader::new(file)).ok()?;
    if cached.version != REGISTRY_INDEX_CACHE_VERSION
        || &cached.meta != expected_meta
        || cached.entries.is_empty()
    {
        return None;
    }
    Some(Arc::new(RegistryIndex::from_disk_entries(&cached.entries)))
}

pub(crate) fn load_registry_index_from_roots_with_cache(
    roots: &[PathBuf],
    cache_dir: Option<&Path>,
) -> Option<Arc<RegistryIndex>> {
    for root in roots {
        let index_path = root.join("library_index.json");
        let Some(meta) = LibraryIndexFileMeta::from_path(&index_path) else {
            continue;
        };
        let t0 = perf_trace::now();
        if let Some(index) = get_registry_index_from_mem(&index_path, &meta) {
            perf_trace::finish(
                t0,
                "registry.load_index",
                "data",
                json!({ "tier": "mem", "hit": true, "bytes": meta.index_len, "names": index.names.len() }),
            );
            return Some(index);
        }

        let _rebuild_guard = INDEX_REBUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(index) = get_registry_index_from_mem(&index_path, &meta) {
            perf_trace::finish(
                t0,
                "registry.load_index",
                "data",
                json!({ "tier": "mem_after_lock", "hit": true, "bytes": meta.index_len, "names": index.names.len() }),
            );
            return Some(index);
        }

        if let Some(dir) = cache_dir {
            if let Some(index) = read_disk_registry_cache(dir, &meta) {
                let count = index.names.len();
                store_registry_index_in_mem(&index_path, &meta, Arc::clone(&index));
                perf_trace::finish(
                    t0,
                    "registry.load_index",
                    "data",
                    json!({ "tier": "disk", "hit": true, "bytes": meta.index_len, "names": count }),
                );
                return Some(index);
            }
            let Some((_, index)) =
                crate::engine::library_manager::catalog::rebuild_index_caches_locked(
                    &index_path,
                    dir,
                    &meta,
                )
            else {
                continue;
            };
            perf_trace::finish(
                t0,
                "registry.load_index",
                "data",
                json!({ "tier": "rebuild", "hit": false, "bytes": meta.index_len, "names": index.names.len() }),
            );
            return Some(index);
        }

        let Ok(file) = File::open(&index_path) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_reader::<_, RawIndexFile>(BufReader::new(file)) else {
            continue;
        };
        let arc = Arc::new(RegistryIndex::from_raw_libs(&parsed.libraries));
        let count = arc.names.len();
        store_registry_index_in_mem(&index_path, &meta, Arc::clone(&arc));
        perf_trace::finish(
            t0,
            "registry.load_index",
            "data",
            json!({ "tier": "stream_uncached", "hit": false, "bytes": meta.index_len, "names": count }),
        );
        return Some(arc);
    }
    None
}

#[cfg(test)]
pub(crate) fn load_registry_index_from_roots(roots: &[PathBuf]) -> Option<Arc<RegistryIndex>> {
    load_registry_index_from_roots_with_cache(roots, None)
}
