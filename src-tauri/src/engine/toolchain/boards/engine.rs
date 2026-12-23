use super::cache::{
    board_options_cache_path, board_options_lock_for, board_options_mem_cache,
    boards_bg_refresh_active, boards_cache_path, boards_mem_cache, boards_refresh_lock,
    compute_boards_fingerprint, packages_fingerprint, parse_listall_boards_from_reader,
    read_disk_cache, write_disk_cache, BoardOptionsDiskCache, BoardsCacheFingerprint,
    BoardsDiskCache, SyncChildStdout,
};
use super::data::{BUNDLED_BOARDS, POPULAR_BOARD_FQBNS};
use crate::engine::perf_trace;
use crate::engine::platform::resolve_arduino_cli;
use crate::engine::toolchain::state::ToolchainRuntimeState;
use crate::engine::toolchain::ToolchainEngine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardInfo {
    pub name: String,
    pub fqbn: String,
    pub architecture: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_installed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardConfigOptionValue {
    pub value: String,
    pub value_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardConfigOption {
    pub option: String,
    pub option_label: String,
    pub values: Vec<BoardConfigOptionValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
}

impl ToolchainEngine {
    /// Bundled catalog of popular embedded board families.
    pub fn bundled_popular_boards() -> Vec<BoardInfo> {
        BUNDLED_BOARDS
            .iter()
            .map(
                |(name, fqbn, arch, family, platform_name, platform_id)| BoardInfo {
                    name: (*name).to_string(),
                    fqbn: (*fqbn).to_string(),
                    architecture: (*arch).to_string(),
                    family: Some((*family).to_string()),
                    platform_name: Some((*platform_name).to_string()),
                    platform_id: Some((*platform_id).to_string()),
                    is_installed: Some(true),
                },
            )
            .collect()
    }

    fn merge_listall_boards(parsed_boards: Option<Vec<BoardInfo>>) -> Vec<BoardInfo> {
        let mut map: HashMap<String, BoardInfo> = HashMap::new();
        if let Some(boards) = parsed_boards {
            for b in boards {
                map.insert(b.fqbn.clone(), b);
            }
        }

        for bundled in Self::bundled_popular_boards() {
            map.entry(bundled.fqbn.clone()).or_insert(bundled);
        }

        let mut list: Vec<BoardInfo> = map.into_values().collect();
        list.sort_by(|a, b| {
            let pos_a = POPULAR_BOARD_FQBNS.iter().position(|&x| x == a.fqbn);
            let pos_b = POPULAR_BOARD_FQBNS.iter().position(|&x| x == b.fqbn);
            match (pos_a, pos_b) {
                (Some(idx_a), Some(idx_b)) => idx_a.cmp(&idx_b),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => a.name.cmp(&b.name),
            }
        });
        list
    }

    async fn fetch_listall_boards(cli_path: &Path) -> Option<Vec<BoardInfo>> {
        let listall_span = perf_trace::SpanGuard::start("boards.listall_exec", "startup");
        let mut cmd = crate::engine::platform::arduino_cli_tokio_command(cli_path);
        cmd.args(["board", "listall", "--format", "json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                listall_span.finish(json!({ "ok": false }));
                return None;
            }
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill().await;
            let _ = child.wait().await;
            listall_span.finish(json!({ "ok": false }));
            return None;
        };
        let bridge = SyncChildStdout {
            reader: stdout,
            handle: tokio::runtime::Handle::current(),
        };
        let parse_fut =
            tokio::task::spawn_blocking(move || parse_listall_boards_from_reader(bridge));
        let result = tokio::time::timeout(Duration::from_secs(60), async {
            let (parsed_res, status_res) = tokio::join!(parse_fut, child.wait());
            let ok = status_res.is_ok_and(|s| s.success());
            let parsed = parsed_res.ok().flatten();
            if ok {
                parsed
            } else {
                None
            }
        })
        .await;
        let boards = match result {
            Ok(parsed) => parsed,
            Err(_) => {
                #[cfg(unix)]
                if let Some(pid) = child.id() {
                    unsafe {
                        libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
                    }
                }
                #[cfg(windows)]
                if let Some(pid) = child.id() {
                    let _ = tokio::task::spawn_blocking(move || {
                        crate::engine::platform::kill_process_tree_win(pid)
                    })
                    .await;
                }
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        };
        listall_span.finish(json!({ "ok": boards.is_some() }));
        boards
    }

    fn read_boards_mem_cache(
        mem_cache: &std::sync::RwLock<Option<BoardsDiskCache>>,
        fp: &BoardsCacheFingerprint,
    ) -> Option<Vec<BoardInfo>> {
        mem_cache
            .read()
            .ok()?
            .as_ref()
            .filter(|c| &c.fingerprint == fp)
            .map(|c| c.boards.clone())
    }

    async fn read_boards_disk_cache(
        mem_cache: &std::sync::RwLock<Option<BoardsDiskCache>>,
        cache_path: &Path,
        fp: &BoardsCacheFingerprint,
    ) -> Option<Vec<BoardInfo>> {
        let cached = read_disk_cache::<BoardsDiskCache>(cache_path.to_path_buf()).await?;
        if &cached.fingerprint != fp {
            return None;
        }
        if let Ok(mut guard) = mem_cache.write() {
            *guard = Some(cached.clone());
        }
        Some(cached.boards)
    }

    async fn refresh_boards_cache_with<F, Fut>(
        cli_path: &Path,
        cache_path: &Path,
        mem_cache: &std::sync::RwLock<Option<BoardsDiskCache>>,
        fetcher: F,
    ) -> (Vec<BoardInfo>, bool)
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<Vec<BoardInfo>>>,
    {
        let fp = compute_boards_fingerprint(cli_path);
        let _single_flight = boards_refresh_lock().lock().await;
        if let Some(boards) = Self::read_boards_mem_cache(mem_cache, &fp) {
            return (boards, true);
        }
        if let Some(boards) = Self::read_boards_disk_cache(mem_cache, cache_path, &fp).await {
            return (boards, true);
        }
        let cli_missing = !cli_path.exists();
        let listall_boards = if cli_missing { None } else { fetcher().await };
        let cli_ok = cli_missing || listall_boards.is_some();
        let list = Self::merge_listall_boards(listall_boards);
        if cli_ok {
            let entry = BoardsDiskCache {
                fingerprint: fp,
                boards: list.clone(),
            };
            if let Ok(mut guard) = mem_cache.write() {
                *guard = Some(entry.clone());
            }
            write_disk_cache(cache_path.to_path_buf(), entry).await;
        }
        (list, cli_ok)
    }

    /// Return all supported embedded boards: dynamically discovered from arduino-cli
    /// and seamlessly merged with the complete bundled popular board family catalog.
    pub async fn get_default_boards() -> Vec<BoardInfo> {
        let total_t0 = perf_trace::now();
        let cli_path = resolve_arduino_cli();
        let fp = compute_boards_fingerprint(&cli_path);
        let mem_cache = boards_mem_cache();
        if let Some(boards) = Self::read_boards_mem_cache(mem_cache, &fp) {
            perf_trace::finish(
                total_t0,
                "boards.get_default",
                "startup",
                json!({ "tier": "mem", "count": boards.len() }),
            );
            return boards;
        }
        let cache_path = boards_cache_path();
        let (list, cli_ok) =
            Self::refresh_boards_cache_with(&cli_path, &cache_path, mem_cache, || {
                Self::fetch_listall_boards(&cli_path)
            })
            .await;
        perf_trace::finish(
            total_t0,
            "boards.get_default",
            "startup",
            json!({ "tier": if cli_ok { "cli" } else { "cli_failed" }, "count": list.len() }),
        );
        list
    }

    /// Non-blocking startup/UI variant: returns mem/disk cache immediately on hit, or the
    /// 55-entry bundled catalog on miss while refreshing `board listall` in a single-flight
    /// background task after `managed_config_ready` fires and emitting `"boards-updated"`.
    pub async fn get_default_boards_nonblocking(
        state: Arc<ToolchainRuntimeState>,
        app: Option<AppHandle>,
    ) -> Vec<BoardInfo> {
        let cli_path = resolve_arduino_cli();
        Self::get_default_boards_nonblocking_with(
            state,
            cli_path,
            boards_cache_path(),
            boards_mem_cache(),
            boards_bg_refresh_active(),
            |p| async move { Self::fetch_listall_boards(&p).await },
            move |boards| {
                if let Some(handle) = app {
                    let _ = handle.emit("boards-updated", &boards);
                }
            },
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn get_default_boards_nonblocking_with<F, Fut, Emit>(
        state: Arc<ToolchainRuntimeState>,
        cli_path: std::path::PathBuf,
        cache_path: std::path::PathBuf,
        mem_cache: &'static std::sync::RwLock<Option<BoardsDiskCache>>,
        bg_active: &'static std::sync::atomic::AtomicBool,
        fetcher: F,
        on_updated: Emit,
    ) -> Vec<BoardInfo>
    where
        F: FnOnce(std::path::PathBuf) -> Fut + Send + 'static,
        Fut: Future<Output = Option<Vec<BoardInfo>>> + Send + 'static,
        Emit: FnOnce(Vec<BoardInfo>) + Send + 'static,
    {
        let total_t0 = perf_trace::now();
        let fp = compute_boards_fingerprint(&cli_path);
        if let Some(boards) = Self::read_boards_mem_cache(mem_cache, &fp) {
            perf_trace::finish(
                total_t0,
                "boards.get_default",
                "startup",
                json!({ "tier": "mem", "count": boards.len() }),
            );
            return boards;
        }
        if let Some(boards) = Self::read_boards_disk_cache(mem_cache, &cache_path, &fp).await {
            perf_trace::finish(
                total_t0,
                "boards.get_default",
                "startup",
                json!({ "tier": "disk", "count": boards.len() }),
            );
            return boards;
        }

        let bundled = Self::bundled_popular_boards();
        perf_trace::finish(
            total_t0,
            "boards.get_default",
            "startup",
            json!({ "tier": "bundled_deferred", "count": bundled.len() }),
        );
        if bg_active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            tokio::spawn(async move {
                struct ActiveReset(&'static std::sync::atomic::AtomicBool);
                impl Drop for ActiveReset {
                    fn drop(&mut self) {
                        self.0.store(false, Ordering::Release);
                    }
                }
                let _reset = ActiveReset(bg_active);
                // Wait for managed arduino-cli.yaml before spawning listall so the cache
                // fingerprint matches subsequent launches and avoids double enumeration.
                state.wait_for_config_ready(Duration::from_secs(5)).await;
                let bg_t0 = perf_trace::now();
                let (list, cli_ok) =
                    Self::refresh_boards_cache_with(&cli_path, &cache_path, mem_cache, || {
                        fetcher(cli_path.clone())
                    })
                    .await;
                perf_trace::finish(
                    bg_t0,
                    "boards.bg_refresh",
                    "startup",
                    json!({ "ok": cli_ok, "count": list.len() }),
                );
                if cli_ok && !list.is_empty() {
                    on_updated(list);
                }
            });
        }
        bundled
    }

    /// Fetch configurable board options (e.g. Processor / Old Bootloader, CPU Freq, Flash Size)
    pub async fn get_board_options(fqbn: &str) -> Vec<BoardConfigOption> {
        let total_t0 = perf_trace::now();
        let base_fqbn: String = fqbn.split(':').take(3).collect::<Vec<_>>().join(":");
        if base_fqbn.is_empty() {
            return Vec::new();
        }

        let (packages_dirs, hardware_digest) = packages_fingerprint();
        let mem_cache = board_options_mem_cache();
        if let Ok(guard) = mem_cache.read() {
            if let Some(cached) = guard.get(&base_fqbn) {
                if cached.packages_dirs == packages_dirs
                    && cached.hardware_digest == hardware_digest
                {
                    perf_trace::finish(
                        total_t0,
                        "boards.get_options",
                        "startup",
                        json!({ "tier": "mem", "count": cached.options.len() }),
                    );
                    return cached.options.clone();
                }
            }
        }

        let lock = board_options_lock_for(&base_fqbn);
        let _single_flight = lock.lock().await;

        if let Ok(guard) = mem_cache.read() {
            if let Some(cached) = guard.get(&base_fqbn) {
                if cached.packages_dirs == packages_dirs
                    && cached.hardware_digest == hardware_digest
                {
                    perf_trace::finish(
                        total_t0,
                        "boards.get_options",
                        "startup",
                        json!({ "tier": "mem_after_lock", "count": cached.options.len() }),
                    );
                    return cached.options.clone();
                }
            }
        }

        let cache_path = board_options_cache_path(&base_fqbn);
        if let Some(cached) = read_disk_cache::<BoardOptionsDiskCache>(cache_path.clone()).await {
            if cached.packages_dirs == packages_dirs && cached.hardware_digest == hardware_digest {
                let count = cached.options.len();
                if let Ok(mut guard) = mem_cache.write() {
                    guard.insert(base_fqbn, cached.clone());
                }
                perf_trace::finish(
                    total_t0,
                    "boards.get_options",
                    "startup",
                    json!({ "tier": "disk", "count": count }),
                );
                return cached.options;
            }
        }

        let cli_path = resolve_arduino_cli();
        let details_span = perf_trace::SpanGuard::start("boards.details_exec", "startup");
        let spec = crate::engine::process::ProcessSpec::arduino_cli(&cli_path)
            .args(["board", "details", "--fqbn", &base_fqbn, "--format", "json"])
            .timeout(Duration::from_secs(30));
        let details_out = crate::engine::process::run_captured(spec).await;
        details_span.finish(json!({ "ok": details_out.as_ref().is_ok_and(|o| o.success) }));
        let json_str = match details_out {
            Ok(o) if o.success => o.stdout,
            _ => {
                perf_trace::finish(
                    total_t0,
                    "boards.get_options",
                    "startup",
                    json!({ "tier": "cli_failed", "count": 0 }),
                );
                return Vec::new();
            }
        };

        let options = Self::parse_board_options_json(&json_str);
        let count = options.len();
        let entry = BoardOptionsDiskCache {
            packages_dirs,
            hardware_digest,
            options: options.clone(),
        };
        if let Ok(mut guard) = mem_cache.write() {
            guard.insert(base_fqbn, entry.clone());
        }
        write_disk_cache(cache_path, entry).await;
        perf_trace::finish(
            total_t0,
            "boards.get_options",
            "startup",
            json!({ "tier": "cli", "count": count }),
        );

        options
    }

    pub fn parse_board_options_json(json_str: &str) -> Vec<BoardConfigOption> {
        let parsed: serde_json::Value = match serde_json::from_str(json_str) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };

        let mut options = Vec::new();
        if let Some(raw_opts) = parsed.get("config_options").and_then(|v| v.as_array()) {
            for opt in raw_opts {
                let option = opt
                    .get("option")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if option.is_empty() {
                    continue;
                }
                let option_label = opt
                    .get("option_label")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&option)
                    .to_string();

                let mut values = Vec::new();
                let mut default_value = None;
                if let Some(raw_vals) = opt.get("values").and_then(|v| v.as_array()) {
                    for val in raw_vals {
                        let v_id = val
                            .get("value")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        if v_id.is_empty() {
                            continue;
                        }
                        let v_label = val
                            .get("value_label")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&v_id)
                            .to_string();
                        let selected = val.get("selected").and_then(|v| v.as_bool());
                        if selected == Some(true) && default_value.is_none() {
                            default_value = Some(v_id.clone());
                        }
                        values.push(BoardConfigOptionValue {
                            value: v_id,
                            value_label: v_label,
                            selected,
                        });
                    }
                }
                if default_value.is_none() {
                    default_value = values.first().map(|v| v.value.clone());
                }

                options.push(BoardConfigOption {
                    option,
                    option_label,
                    values,
                    default_value,
                });
            }
        }

        options
    }
}
