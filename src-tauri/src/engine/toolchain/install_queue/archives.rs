use super::archive_index::{collect_archives_from_index, ArchiveDownloadSpec};
use crate::engine::http::{get_checked_url, shared_http_client};
use crate::engine::library_manager::catalog::compare_versions;
use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::toolchain::cores;
use crate::engine::toolchain::state::ToolchainRuntimeState;
use reqwest::StatusCode;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;

const CHUNK_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_STALL_RETRIES: u32 = 3;
const MAX_ARCHIVE_TOTAL_ATTEMPTS: u32 = 12;

#[derive(Debug)]
pub(super) enum ArchiveErr {
    Cancelled,
    Connect(String),
    Other(String),
}

async fn await_or_cancel<F, T>(state: &ToolchainRuntimeState, fut: F) -> Result<T, ArchiveErr>
where
    F: std::future::Future<Output = T>,
{
    let mut shutdown_rx = state.shutdown_receiver();
    let notified = state.core_install_cancel_notify.notified();
    tokio::pin!(notified);
    notified.as_mut().enable();
    if state.is_shutting_down() || state.is_core_install_cancelled() {
        return Err(ArchiveErr::Cancelled);
    }
    tokio::select! {
        biased;
        _ = &mut notified => Err(ArchiveErr::Cancelled),
        _ = shutdown_rx.changed() => Err(ArchiveErr::Cancelled),
        out = fut => Ok(out),
    }
}

pub(crate) fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Open error: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Read error: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub(super) fn parse_content_range_start(header: Option<&str>) -> Option<u64> {
    let trimmed = header?.trim();
    if trimmed.len() < 6 || !trimmed[..5].eq_ignore_ascii_case("bytes") {
        return None;
    }
    let after_unit = trimmed[5..].strip_prefix(char::is_whitespace)?.trim();
    let (range_part, _) = after_unit.split_once('/')?;
    let (start, _) = range_part.split_once('-')?;
    start.trim().parse::<u64>().ok()
}

fn is_retryable_status(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::REQUEST_TIMEOUT
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::INTERNAL_SERVER_ERROR
            | StatusCode::BAD_GATEWAY
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT
    )
}

async fn flush_and_sync(file: &mut tokio::fs::File) -> Result<(), String> {
    file.flush()
        .await
        .map_err(|e| format!("Flush error: {}", e))?;
    file.sync_data()
        .await
        .map_err(|e| format!("Sync error: {}", e))
}

async fn verify_sha256(path: &Path, expected: &str) -> Result<bool, String> {
    let owned = path.to_path_buf();
    let actual = tokio::task::spawn_blocking(move || compute_file_sha256(&owned))
        .await
        .map_err(|e| format!("SHA-256 task error: {}", e))??;
    Ok(actual == expected)
}

async fn finalize_part(
    part: &Path,
    final_path: &Path,
    spec: &ArchiveDownloadSpec,
) -> Result<bool, String> {
    if let Some(expected) = &spec.expected_sha256 {
        if !verify_sha256(part, expected).await? {
            let _ = tokio::fs::remove_file(part).await;
            return Ok(false);
        }
    }
    crate::engine::platform_fs::rename_with_retry_async(part, final_path)
        .await
        .map_err(|e| format!("Failed finalizing {}: {}", spec.file_name, e))?;
    Ok(true)
}

async fn retry_or_fail(
    state: &ToolchainRuntimeState,
    stall_retries: &mut u32,
    made_progress: bool,
    err: ArchiveErr,
) -> Result<(), ArchiveErr> {
    if made_progress {
        *stall_retries = 0;
    } else {
        *stall_retries += 1;
        if *stall_retries >= MAX_STALL_RETRIES {
            return Err(err);
        }
    }
    let delay = if made_progress {
        Duration::from_millis(500)
    } else {
        Duration::from_secs(1u64 << (*stall_retries - 1).min(2))
    };
    await_or_cancel(state, tokio::time::sleep(delay)).await
}

fn emit_archive_progress(
    state: &ToolchainRuntimeState,
    app: Option<&AppHandle>,
    platform_id: &str,
    spec: &ArchiveDownloadSpec,
    (idx, total): (usize, usize),
    downloaded: u64,
    total_bytes: Option<u64>,
) {
    let denom = total.max(1) as u16;
    let (msg, overall) = if let Some(tot) = total_bytes.filter(|t| *t > 0) {
        let pct = ((downloaded as f64 / tot as f64) * 100.0).min(100.0) as u8;
        let o = 20 + (((idx as u16 * 100 + pct as u16) * 60) / (denom * 100)) as u8;
        (
            format!(
                "Downloading {} ({}/{}) — {}%",
                spec.file_name,
                idx + 1,
                total,
                pct
            ),
            o,
        )
    } else {
        let mib = downloaded as f64 / (1024.0 * 1024.0);
        let o = 20 + ((idx as u16 * 60) / denom) as u8;
        (
            format!(
                "Downloading {} ({}/{}) — {:.1} MiB",
                spec.file_name,
                idx + 1,
                total,
                mib
            ),
            o,
        )
    };
    let clamped = overall.min(80);
    if let Ok(mut st) = state.queue_state.try_lock() {
        st.progress.insert(
            platform_id.to_string(),
            crate::engine::toolchain::state::JobProgress {
                pct: clamped,
                message: msg.clone(),
            },
        );
    }
    cores::emit_core_progress(app, platform_id, "download", &msg, clamped);
}

async fn existing_file_valid(path: &Path, spec: &ArchiveDownloadSpec) -> bool {
    let Ok(meta) = tokio::fs::metadata(path).await else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    if let Some(expected) = &spec.expected_sha256 {
        return verify_sha256(path, expected).await.unwrap_or(false);
    }
    spec.expected_size
        .map_or(meta.len() > 0, |sz| meta.len() == sz)
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn download_archive_with_resume(
    state: &ToolchainRuntimeState,
    client: &reqwest::Client,
    spec: &ArchiveDownloadSpec,
    staging_dir: &Path,
    platform_id: &str,
    (idx, total): (usize, usize),
    app: Option<&AppHandle>,
    idle_timeout: Duration,
) -> Result<(), ArchiveErr> {
    let final_path = staging_dir.join(&spec.file_name);
    if tokio::fs::metadata(&final_path)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        if existing_file_valid(&final_path, spec).await {
            return Ok(());
        }
        let _ = tokio::fs::remove_file(&final_path).await;
    }

    let part_path = staging_dir.join(format!("{}.part", spec.file_name));
    let mut stall_retries: u32 = 0;

    for _ in 0..MAX_ARCHIVE_TOTAL_ATTEMPTS {
        if state.is_shutting_down() || state.is_core_install_cancelled() {
            return Err(ArchiveErr::Cancelled);
        }

        let mut existing_len = tokio::fs::metadata(&part_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if let Some(expected_size) = spec.expected_size {
            if existing_len == expected_size && existing_len > 0 {
                match finalize_part(&part_path, &final_path, spec).await {
                    Ok(true) => return Ok(()),
                    Ok(false) => {
                        let msg = format!("SHA-256 verification failed for {}", spec.file_name);
                        retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg))
                            .await?;
                        continue;
                    }
                    Err(e) => return Err(ArchiveErr::Other(e)),
                }
            }
            if existing_len > expected_size {
                let _ = tokio::fs::remove_file(&part_path).await;
                existing_len = 0;
            }
        }

        let mut req = get_checked_url(client, &spec.url, "core archive download")
            .await
            .map_err(|e| ArchiveErr::Other(e.to_string()))?;
        if existing_len > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={}-", existing_len));
        }

        let mut res =
            match await_or_cancel(state, tokio::time::timeout(idle_timeout, req.send())).await? {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    let msg = format!("Download failed for {}: {}", spec.file_name, e);
                    let err = if e.is_connect() {
                        ArchiveErr::Connect(msg)
                    } else {
                        ArchiveErr::Other(msg)
                    };
                    if e.is_builder() {
                        return Err(err);
                    }
                    retry_or_fail(state, &mut stall_retries, false, err).await?;
                    continue;
                }
                Err(_) => {
                    let msg = format!("Timed out waiting for headers for {}", spec.file_name);
                    retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg)).await?;
                    continue;
                }
            };

        let status = res.status();
        if status == StatusCode::RANGE_NOT_SATISFIABLE {
            if existing_len > 0 && spec.expected_sha256.is_some() {
                if let Ok(true) = finalize_part(&part_path, &final_path, spec).await {
                    return Ok(());
                }
            }
            let _ = tokio::fs::remove_file(&part_path).await;
            let msg = format!("Range not satisfiable for {}", spec.file_name);
            retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg)).await?;
            continue;
        }
        if !status.is_success() {
            let msg = format!("HTTP {} downloading {}", status, spec.file_name);
            if is_retryable_status(status) {
                retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg)).await?;
                continue;
            }
            return Err(ArchiveErr::Other(msg));
        }

        let is_partial = status == StatusCode::PARTIAL_CONTENT && existing_len > 0;
        if is_partial {
            let hdr = res
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok());
            if parse_content_range_start(hdr) != Some(existing_len) {
                let _ = tokio::fs::remove_file(&part_path).await;
                let msg = format!("Invalid Content-Range header for {}", spec.file_name);
                retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg)).await?;
                continue;
            }
        }

        let total_bytes = spec.expected_size.or_else(|| {
            res.content_length()
                .map(|c| if is_partial { existing_len + c } else { c })
        });
        let mut file = if is_partial {
            tokio::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&part_path)
                .await
        } else {
            tokio::fs::File::create(&part_path).await
        }
        .map_err(|e| ArchiveErr::Other(format!("Failed opening .part file: {}", e)))?;

        let initial_downloaded = if is_partial { existing_len } else { 0 };
        let mut downloaded = initial_downloaded;
        let mut last_pct: u8 = total_bytes
            .filter(|t| *t > 0)
            .map(|t| ((downloaded as f64 / t as f64) * 100.0).min(100.0) as u8)
            .unwrap_or(0);
        let mut last_emit = Instant::now();
        let mut stream_err: Option<ArchiveErr> = None;

        loop {
            match await_or_cancel(state, tokio::time::timeout(idle_timeout, res.chunk())).await {
                Err(err) => {
                    let _ = flush_and_sync(&mut file).await;
                    return Err(err);
                }
                Ok(Err(_)) => {
                    stream_err = Some(ArchiveErr::Other(format!(
                        "Stalled downloading {} after {}s without data",
                        spec.file_name,
                        idle_timeout.as_secs()
                    )));
                    break;
                }
                Ok(Ok(Err(e))) => {
                    stream_err = Some(ArchiveErr::Other(format!(
                        "Stream error on {}: {}",
                        spec.file_name, e
                    )));
                    break;
                }
                Ok(Ok(Ok(None))) => break,
                Ok(Ok(Ok(Some(chunk)))) => {
                    if state.is_shutting_down() || state.is_core_install_cancelled() {
                        let _ = flush_and_sync(&mut file).await;
                        return Err(ArchiveErr::Cancelled);
                    }
                    if let Err(e) = file.write_all(&chunk).await {
                        let _ = flush_and_sync(&mut file).await;
                        return Err(ArchiveErr::Other(format!(
                            "Write error on {}: {}",
                            spec.file_name, e
                        )));
                    }
                    downloaded = downloaded.saturating_add(chunk.len() as u64);
                    let emit = if let Some(tot) = total_bytes.filter(|t| *t > 0) {
                        let pct = ((downloaded as f64 / tot as f64) * 100.0).min(100.0) as u8;
                        let hit = pct >= last_pct.saturating_add(5)
                            || pct == 100
                            || (pct > last_pct && last_emit.elapsed() >= Duration::from_secs(2));
                        if hit {
                            last_pct = pct;
                        }
                        hit
                    } else {
                        last_emit.elapsed() >= Duration::from_secs(2)
                    };
                    if emit {
                        emit_archive_progress(
                            state,
                            app,
                            platform_id,
                            spec,
                            (idx, total),
                            downloaded,
                            total_bytes,
                        );
                        last_emit = Instant::now();
                    }
                }
            }
        }

        flush_and_sync(&mut file)
            .await
            .map_err(|e| ArchiveErr::Other(format!("{} ({})", e, spec.file_name)))?;
        drop(file);

        let made_progress = downloaded > initial_downloaded;
        if let Some(err) = stream_err {
            retry_or_fail(state, &mut stall_retries, made_progress, err).await?;
            continue;
        }
        if let Some(expected_size) = spec.expected_size {
            if downloaded < expected_size {
                let msg = format!(
                    "Incomplete download for {} ({}/{} bytes)",
                    spec.file_name, downloaded, expected_size
                );
                retry_or_fail(
                    state,
                    &mut stall_retries,
                    made_progress,
                    ArchiveErr::Other(msg),
                )
                .await?;
                continue;
            }
        }

        match finalize_part(&part_path, &final_path, spec).await {
            Ok(true) => return Ok(()),
            Ok(false) => {
                let msg = format!(
                    "SHA-256 verification failed for {} (corrupt download removed)",
                    spec.file_name
                );
                retry_or_fail(state, &mut stall_retries, false, ArchiveErr::Other(msg)).await?;
            }
            Err(e) => return Err(ArchiveErr::Other(e)),
        }
    }

    Err(ArchiveErr::Other(format!(
        "Exceeded maximum resume attempts ({}) for {}",
        MAX_ARCHIVE_TOTAL_ATTEMPTS, spec.file_name
    )))
}

fn find_best_archives(
    data_dir: &Path,
    packager: &str,
    arch: &str,
    version: Option<&str>,
) -> Option<(String, Vec<ArchiveDownloadSpec>)> {
    let mut index_paths: Vec<PathBuf> = fs::read_dir(data_dir)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            (name.starts_with("package_") && name.ends_with("_index.json") && path.is_file())
                .then_some(path)
        })
        .collect();
    index_paths.sort();

    let mut best: Option<(String, Vec<ArchiveDownloadSpec>)> = None;
    for path in index_paths {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some((ver, specs)) = collect_archives_from_index(&json, packager, arch, version) {
            if version.is_some() {
                return Some((ver, specs));
            }
            if best
                .as_ref()
                .is_none_or(|(best_ver, _)| compare_versions(&ver, best_ver) == Ordering::Greater)
            {
                best = Some((ver, specs));
            }
        }
    }
    best
}

pub(crate) async fn prefetch_core_archives(
    state: &ToolchainRuntimeState,
    platform_id: &str,
    version: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<Option<String>, String> {
    let Some((packager, arch)) = platform_id.split_once(':') else {
        return Ok(None);
    };
    let Some(data_dir) = resolve_arduino_data_dirs().into_iter().next() else {
        return Ok(None);
    };
    let staging_dir = data_dir.join("staging").join("packages");
    let _ = tokio::fs::create_dir_all(&staging_dir).await;

    let pkg = packager.to_string();
    let ar = arch.to_string();
    let ver = version.map(ToString::to_string);
    let Some((resolved_version, archives)) = tokio::task::spawn_blocking(move || {
        find_best_archives(&data_dir, &pkg, &ar, ver.as_deref())
    })
    .await
    .unwrap_or(None) else {
        return Ok(None);
    };

    let client = shared_http_client();
    let total = archives.len();
    for (idx, spec) in archives.iter().enumerate() {
        if state.is_shutting_down() || state.is_core_install_cancelled() {
            return Err("Download interrupted".to_string());
        }
        match download_archive_with_resume(
            state,
            client,
            spec,
            &staging_dir,
            platform_id,
            (idx, total),
            app,
            CHUNK_IDLE_TIMEOUT,
        )
        .await
        {
            Ok(()) => {}
            Err(ArchiveErr::Cancelled) => return Err("Download interrupted".to_string()),
            Err(ArchiveErr::Connect(err)) => {
                let msg = format!(
                    "Prefetch stopped on {}: {}; falling back to arduino-cli.",
                    spec.file_name, err
                );
                cores::emit_core_progress(app, platform_id, "warning", &msg, 30);
                break;
            }
            Err(ArchiveErr::Other(err)) => {
                let msg = format!(
                    "Prefetch fallback for {}: {}; arduino-cli will retry it.",
                    spec.file_name, err
                );
                cores::emit_core_progress(app, platform_id, "warning", &msg, 30);
            }
        }
    }

    Ok(Some(resolved_version))
}
