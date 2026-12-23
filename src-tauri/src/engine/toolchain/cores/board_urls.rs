use super::types::BoardCoreInfo;
use crate::engine::http::load_policy_async;
use crate::engine::platform::{
    atomic_write_json, is_arduino_cli_available, managed_arduino_config_path,
    resolve_app_config_dir, resolve_arduino_cli, resolve_arduino_data_dirs,
};
use crate::engine::process::{run_captured, ProcessSpec};
use crate::engine::toolchain::bootstrap;
use crate::engine::toolchain::state::PathFingerprint;
use serde::{Deserialize, Serialize};
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct CoreSearchFingerprint {
    cli: PathFingerprint,
    managed_config: PathFingerprint,
    package_indexes: Vec<(String, PathFingerprint)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CoreSearchDiskCache {
    fingerprint: CoreSearchFingerprint,
    cores: Vec<BoardCoreInfo>,
}

static CORE_SEARCH_MEM_CACHE: OnceLock<StdMutex<Option<CoreSearchDiskCache>>> = OnceLock::new();
static CORE_SEARCH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn core_search_cache_path() -> PathBuf {
    resolve_app_config_dir()
        .join("cache")
        .join("core_search_v1.json")
}

fn is_package_index_filename(name: &str) -> bool {
    name == "package_index.json" || (name.starts_with("package_") && name.ends_with("_index.json"))
}

fn compute_core_search_fingerprint_in_roots(
    cli_path: &Path,
    managed_cfg_path: &Path,
    roots: &[PathBuf],
) -> CoreSearchFingerprint {
    let mut package_indexes = Vec::new();
    for root in roots {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_package_index_filename(&name) {
                continue;
            }
            let path = entry.path();
            if path.is_file() {
                let key = path.to_string_lossy().replace('\\', "/");
                package_indexes.push((key, PathFingerprint::of(&path)));
            }
        }
    }
    package_indexes.sort_by(|a, b| a.0.cmp(&b.0));
    CoreSearchFingerprint {
        cli: PathFingerprint::of(cli_path),
        managed_config: PathFingerprint::of(managed_cfg_path),
        package_indexes,
    }
}

fn read_managed_additional_urls(cfg_path: &Path) -> Vec<String> {
    fs::read_to_string(cfg_path)
        .map(|raw| bootstrap::parse_existing_additional_urls(&raw))
        .unwrap_or_default()
}

pub async fn manage_additional_board_urls(
    action: String,
    url: Option<String>,
) -> Result<Vec<String>, String> {
    let cfg_path = bootstrap::ensure_managed_arduino_config()?;
    if !is_arduino_cli_available() {
        return match action.trim().to_ascii_lowercase().as_str() {
            "list" | "" => Ok(bootstrap::DEFAULT_BOARD_URLS
                .iter()
                .map(|s| (*s).to_string())
                .collect()),
            _ => Err("arduino-cli runtime is unavailable.".to_string()),
        };
    }

    let mut urls = read_managed_additional_urls(&cfg_path);

    match action.trim().to_ascii_lowercase().as_str() {
        "list" | "" => return Ok(urls),
        "add" => {
            let target_url = url
                .map(|u| u.trim().to_string())
                .filter(|u| !u.is_empty())
                .ok_or_else(|| "URL is required for 'add' action".to_string())?;
            let policy = load_policy_async().await;
            crate::engine::policy::validate_git_or_network_url(
                &target_url,
                &policy,
                "board manager URL configuration",
            )
            .map_err(|e| e.to_string())?;
            if urls.iter().any(|u| u == &target_url) {
                return Ok(urls);
            }
            urls.push(target_url);
        }
        "remove" => {
            let target_url = url
                .map(|u| u.trim().to_string())
                .filter(|u| !u.is_empty())
                .ok_or_else(|| "URL is required for 'remove' action".to_string())?;
            let before = urls.len();
            urls.retain(|u| u != &target_url);
            if urls.len() == before {
                return Ok(urls);
            }
        }
        other => {
            return Err(format!(
                "Unsupported action '{}'. Expected list, add, or remove.",
                other
            ));
        }
    }

    let cli = resolve_arduino_cli();
    let set_out = run_captured(
        ProcessSpec::arduino_cli(&cli)
            .args(["config", "set", "board_manager.additional_urls"])
            .args(&urls)
            .timeout(Duration::from_secs(15)),
    )
    .await
    .map_err(|e| format!("Failed to update board_manager.additional_urls: {}", e))?;
    if !set_out.success {
        return Err(set_out.stderr.trim().to_string());
    }

    Ok(urls)
}

async fn fetch_search_cores_cached_with<F, Fut>(
    fp: CoreSearchFingerprint,
    cache_path: PathBuf,
    mem_cache: &StdMutex<Option<CoreSearchDiskCache>>,
    lock: &tokio::sync::Mutex<()>,
    fetcher: F,
) -> Vec<BoardCoreInfo>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Option<String>>,
{
    let can_cache = !fp.package_indexes.is_empty();
    if can_cache {
        if let Ok(guard) = mem_cache.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.fingerprint == fp {
                    return cached.cores.clone();
                }
            }
        }
    }

    let _single_flight = lock.lock().await;
    if can_cache {
        if let Ok(guard) = mem_cache.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.fingerprint == fp {
                    return cached.cores.clone();
                }
            }
        }
        let disk_path = cache_path.clone();
        if let Ok(Some(cached)) = tokio::task::spawn_blocking(move || {
            fs::read(&disk_path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<CoreSearchDiskCache>(&bytes).ok())
        })
        .await
        {
            if cached.fingerprint == fp && !cached.cores.is_empty() {
                let cores = cached.cores.clone();
                if let Ok(mut guard) = mem_cache.lock() {
                    *guard = Some(cached);
                }
                return cores;
            }
        }
    }

    let Some(search_json) = fetcher().await else {
        return Vec::new();
    };
    let cores = super::parse::parse_search_cores_json(&search_json);
    if can_cache && !cores.is_empty() {
        let entry = CoreSearchDiskCache {
            fingerprint: fp,
            cores: cores.clone(),
        };
        if let Ok(mut guard) = mem_cache.lock() {
            *guard = Some(entry.clone());
        }
        let _ = tokio::task::spawn_blocking(move || {
            let _ = atomic_write_json(&cache_path, &entry);
        })
        .await;
    }
    cores
}

pub async fn list_board_cores(
    state: &crate::engine::toolchain::state::ToolchainRuntimeState,
) -> Result<Vec<BoardCoreInfo>, String> {
    let cli = resolve_arduino_cli();
    let cfg_path = managed_arduino_config_path();
    let roots = resolve_arduino_data_dirs();
    let fp = compute_core_search_fingerprint_in_roots(&cli, &cfg_path, &roots);
    let mem_cache = CORE_SEARCH_MEM_CACHE.get_or_init(|| StdMutex::new(None));
    let lock = CORE_SEARCH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));

    let installed_fut = bootstrap::get_installed_cores_cached(state);
    let search_fut =
        fetch_search_cores_cached_with(fp, core_search_cache_path(), mem_cache, lock, || async {
            run_captured(
                ProcessSpec::arduino_cli(&cli)
                    .args(["core", "search", "--format", "json"])
                    .max_bytes(Some(32 * 1024 * 1024))
                    .timeout(Duration::from_secs(30)),
            )
            .await
            .ok()
            .filter(|o| o.success)
            .map(|o| o.stdout)
        });

    let (inst_res, search_cores) = tokio::join!(installed_fut, search_fut);
    let installed = inst_res.unwrap_or_default();
    Ok(super::parse::merge_installed_and_search_cores_info(
        &installed,
        &search_cores,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn read_managed_additional_urls_handles_empty_and_sibling_keys() {
        let dir = std::env::temp_dir().join(format!("fc_board_urls_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let cfg = dir.join("arduino-cli.yaml");
        fs::write(
            &cfg,
            "board_manager:\n  additional_urls:\n    - https://example.com/a.json\n  other_key:\n    - https://ignored.example/b.json\ndirectories:\n  user: /tmp\n",
        )
        .unwrap();
        assert_eq!(
            read_managed_additional_urls(&cfg),
            vec!["https://example.com/a.json".to_string()]
        );

        fs::write(
            &cfg,
            "board_manager:\n  additional_urls: []\n  other:\n    - https://ignored.example/c.json\n",
        )
        .unwrap();
        assert!(read_managed_additional_urls(&cfg).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn core_search_cache_hits_and_invalidates_on_package_index_change() {
        let root = std::env::temp_dir().join(format!("fc_core_search_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let cli = root.join("arduino-cli");
        let cfg = root.join("arduino-cli.yaml");
        let pkg_idx = root.join("package_index.json");
        fs::write(&cli, b"stub").unwrap();
        fs::write(&cfg, b"board_manager:\n").unwrap();
        fs::write(&pkg_idx, b"{}").unwrap();
        let cache_path = root.join("core_search_v1.json");
        let mem = StdMutex::new(None);
        let lock = tokio::sync::Mutex::new(());
        let spawns = Arc::new(AtomicUsize::new(0));

        let payload = r#"{"platforms":[{"id":"esp32:esp32","latest_version":"3.0.7","name":"esp32","installed_version":"3.0.7"}]}"#;
        let run = |fp| {
            let spawns = Arc::clone(&spawns);
            let cache_path = cache_path.clone();
            let mem = &mem;
            let lock = &lock;
            async move {
                fetch_search_cores_cached_with(fp, cache_path, mem, lock, move || async move {
                    spawns.fetch_add(1, Ordering::SeqCst);
                    Some(payload.to_string())
                })
                .await
            }
        };

        let fp1 = compute_core_search_fingerprint_in_roots(&cli, &cfg, std::slice::from_ref(&root));
        let first = run(fp1.clone()).await;
        assert_eq!(first.len(), 1);
        assert!(!first[0].is_installed);
        assert_eq!(first[0].installed_version, None);
        assert_eq!(spawns.load(Ordering::SeqCst), 1);
        assert!(cache_path.is_file());

        let second = run(fp1.clone()).await;
        assert_eq!(second.len(), 1);
        assert_eq!(spawns.load(Ordering::SeqCst), 1);

        // Simulate fresh process (clear mem cache) -> hits disk cache without spawning.
        *mem.lock().unwrap() = None;
        let third = run(fp1).await;
        assert_eq!(third.len(), 1);
        assert_eq!(spawns.load(Ordering::SeqCst), 1);

        // Update package_index.json -> invalidates cache and re-fetches.
        std::thread::sleep(Duration::from_millis(20));
        fs::write(&pkg_idx, b"{\"packages\":[]}").unwrap();
        let fp2 = compute_core_search_fingerprint_in_roots(&cli, &cfg, std::slice::from_ref(&root));
        let _fourth = run(fp2).await;
        assert_eq!(spawns.load(Ordering::SeqCst), 2);
        let _ = fs::remove_dir_all(&root);
    }
}
