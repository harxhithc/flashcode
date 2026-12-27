use super::manifest::{is_retryable_status, is_security_error, parse_retry_after};
use super::{read_meta, remove_files, StagedMeta, UpdaterProgressEvent};
use crate::engine::error::AppError;
use crate::engine::platform::atomic_write_json;
use reqwest::header::{ACCEPT, CONTENT_LENGTH, CONTENT_RANGE, ETAG, IF_RANGE, RANGE};
use reqwest::{Client, StatusCode, Url};
use std::path::Path;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;
pub(super) const MAX_DOWNLOAD_ATTEMPTS: usize = 5;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

pub(super) struct DownloadJob<'a> {
    pub url: Url,
    pub version: &'a str,
    pub signature_sha256: &'a str,
    pub part_path: &'a Path,
    pub bin_path: &'a Path,
    pub meta_path: &'a Path,
    pub max_attempts: usize,
    pub stall_timeout: Duration,
    pub backoff_base: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ContentRange {
    pub start: u64,
    pub total: Option<u64>,
    pub wildcard: bool,
}

struct AttemptState {
    attempt: usize,
    expected_total: u64,
    resumed: bool,
}

fn strong_etag(resp: &reqwest::Response) -> Option<String> {
    let raw = resp.headers().get(ETAG)?.to_str().ok()?.trim();
    if raw.is_empty() || raw.starts_with("W/") || raw.starts_with("w/") {
        return None;
    }
    Some(raw.to_string())
}

pub(super) fn parse_content_range(header: &str) -> Option<ContentRange> {
    let rest = header.trim().strip_prefix("bytes ")?.trim();
    let (range_part, total_part) = rest.split_once('/')?;
    let total = if total_part.trim() == "*" {
        None
    } else {
        Some(total_part.trim().parse::<u64>().ok()?)
    };
    if range_part.trim() == "*" {
        return Some(ContentRange {
            start: 0,
            total,
            wildcard: true,
        });
    }
    let (start_s, end_s) = range_part.split_once('-')?;
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = end_s.trim().parse::<u64>().ok()?;
    if end < start {
        return None;
    }
    Some(ContentRange {
        start,
        total,
        wildcard: false,
    })
}

async fn verify_and_promote_part<V, P>(
    job: &DownloadJob<'_>,
    downloaded_bytes: u64,
    state: &AttemptState,
    verify_fn: V,
    on_progress: &mut P,
) -> Result<u64, AppError>
where
    V: Fn(&[u8]) -> Result<(), AppError> + Send + 'static,
    P: FnMut(UpdaterProgressEvent),
{
    let detail = Some("Verifying Ed25519 signature and version...".to_string());
    emit_state(
        on_progress,
        job,
        "verifying",
        downloaded_bytes,
        state,
        detail,
    );

    let part_clone = job.part_path.to_path_buf();
    let verify_res = tokio::task::spawn_blocking(move || -> Result<u64, AppError> {
        let bytes = std::fs::read(&part_clone)?;
        verify_fn(&bytes)?;
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to run signature verification: {}", e)))?;

    match verify_res {
        Ok(len) => {
            crate::engine::platform_fs::rename_with_retry(job.part_path, job.bin_path)?;
            Ok(len)
        }
        Err(err) => {
            // Purge poisoned bytes immediately so retries never resume corrupted data.
            remove_files(&[job.part_path, job.bin_path, job.meta_path]);
            Err(err)
        }
    }
}

pub(super) async fn download_and_verify_resumable<V, P>(
    client: &Client,
    job: DownloadJob<'_>,
    verify_fn: V,
    mut on_progress: P,
) -> Result<u64, AppError>
where
    V: Fn(&[u8]) -> Result<(), AppError> + Send + Clone + 'static,
    P: FnMut(UpdaterProgressEvent),
{
    if let Some(parent) = job.part_path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let mut meta = read_meta(job.meta_path);
    if !meta.as_ref().is_some_and(|m| {
        m.version == job.version
            && m.url == job.url.as_str()
            && m.signature_sha256 == job.signature_sha256
    }) {
        remove_files(&[job.part_path, job.bin_path, job.meta_path]);
        meta = None;
    }

    let mut offset = tokio::fs::metadata(job.part_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    if offset > MAX_UPDATE_BYTES {
        remove_files(&[job.part_path, job.meta_path]);
        offset = 0;
        meta = None;
    }

    let mut last_err: Option<AppError> = None;

    for attempt in 1..=job.max_attempts {
        let mut req = client
            .get(job.url.clone())
            .header(ACCEPT, "application/octet-stream");
        let resumed = offset > 0;
        if resumed {
            req = req.header(RANGE, format!("bytes={offset}-"));
            if let Some(etag) = meta.as_ref().and_then(|m| m.etag.as_deref()) {
                req = req.header(IF_RANGE, etag);
            }
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                last_err = Some(AppError::Network(format!(
                    "Download request failed: {}",
                    err
                )));
                if attempt < job.max_attempts {
                    let st = AttemptState {
                        attempt,
                        expected_total: meta.as_ref().and_then(|m| m.total_bytes).unwrap_or(0),
                        resumed,
                    };
                    let msg = format!(
                        "Connection dropped; retrying ({}/{})...",
                        attempt + 1,
                        job.max_attempts
                    );
                    emit_state(
                        &mut on_progress,
                        &job,
                        "downloading",
                        offset,
                        &st,
                        Some(msg),
                    );
                    tokio::time::sleep(backoff_delay(job.backoff_base, attempt)).await;
                    continue;
                }
                break;
            }
        };

        let status = resp.status();
        if status == StatusCode::RANGE_NOT_SATISFIABLE {
            let total_hdr = resp
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range)
                .and_then(|r| r.total);
            if let Some(total) = total_hdr.filter(|&t| t > 0 && offset == t) {
                let st = AttemptState {
                    attempt,
                    expected_total: total,
                    resumed: true,
                };
                return verify_and_promote_part(
                    &job,
                    offset,
                    &st,
                    verify_fn.clone(),
                    &mut on_progress,
                )
                .await;
            }
            remove_files(&[job.part_path, job.meta_path]);
            offset = 0;
            meta = None;
            last_err = Some(AppError::Network(
                "Resumed range rejected; restarting download.".to_string(),
            ));
            continue;
        }

        if !status.is_success() {
            let err = AppError::Network(format!(
                "Download request failed with HTTP {}.",
                status.as_u16()
            ));
            if is_retryable_status(status) && attempt < job.max_attempts {
                let wait = parse_retry_after(&resp)
                    .unwrap_or_else(|| backoff_delay(job.backoff_base, attempt));
                last_err = Some(err);
                let st = AttemptState {
                    attempt,
                    expected_total: meta.as_ref().and_then(|m| m.total_bytes).unwrap_or(0),
                    resumed,
                };
                let msg = format!(
                    "Server busy (HTTP {}); retrying ({}/{})...",
                    status.as_u16(),
                    attempt + 1,
                    job.max_attempts
                );
                emit_state(
                    &mut on_progress,
                    &job,
                    "downloading",
                    offset,
                    &st,
                    Some(msg),
                );
                tokio::time::sleep(wait).await;
                continue;
            }
            return Err(err);
        }

        let new_etag = strong_etag(&resp);
        let content_len = resp
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok());
        let (append, total_bytes) =
            match resolve_response_plan(&resp, status, content_len, offset, meta.as_ref()) {
                Ok(plan) => plan,
                Err(msg) => {
                    remove_files(&[job.part_path, job.meta_path]);
                    offset = 0;
                    meta = None;
                    last_err = Some(AppError::Network(msg));
                    continue;
                }
            };
        if !append {
            offset = 0;
        }

        if let Some(total) = total_bytes {
            if total > MAX_UPDATE_BYTES {
                remove_files(&[job.part_path, job.meta_path]);
                return Err(AppError::InvalidInput(format!(
                    "Update package ({} bytes) exceeds maximum allowed size.",
                    total
                )));
            }
        }

        let updated_meta = StagedMeta {
            version: job.version.to_string(),
            url: job.url.as_str().to_string(),
            signature_sha256: job.signature_sha256.to_string(),
            etag: new_etag.or_else(|| {
                if append {
                    meta.as_ref().and_then(|m| m.etag.clone())
                } else {
                    None
                }
            }),
            total_bytes,
        };
        let _ = atomic_write_json(job.meta_path, &updated_meta);
        meta = Some(updated_meta);

        let expected_total = total_bytes.unwrap_or(0);
        let state = AttemptState {
            attempt,
            expected_total,
            resumed: append,
        };
        let initial_detail = if append {
            Some("Resuming interrupted download...".to_string())
        } else if attempt > 1 {
            Some(format!(
                "Retrying download ({}/{})...",
                attempt, job.max_attempts
            ))
        } else {
            None
        };
        emit_state(
            &mut on_progress,
            &job,
            "downloading",
            offset,
            &state,
            initial_detail,
        );

        if let Some(err) =
            stream_body_to_file(resp, &job, &mut offset, &state, &mut on_progress).await?
        {
            if matches!(err, AppError::InvalidInput(_)) {
                return Err(err);
            }
            last_err = Some(err);
            if attempt < job.max_attempts {
                let st = AttemptState {
                    attempt,
                    expected_total,
                    resumed: offset > 0,
                };
                let msg = format!(
                    "Connection dropped; resuming ({}/{})...",
                    attempt + 1,
                    job.max_attempts
                );
                emit_state(
                    &mut on_progress,
                    &job,
                    "downloading",
                    offset,
                    &st,
                    Some(msg),
                );
                tokio::time::sleep(backoff_delay(job.backoff_base, attempt)).await;
                continue;
            }
            break;
        }

        if let Some(expected) = total_bytes {
            if offset < expected {
                last_err = Some(AppError::Network(format!(
                    "Downloaded update was truncated ({} of {} bytes).",
                    offset, expected
                )));
                if attempt < job.max_attempts {
                    let st = AttemptState {
                        attempt,
                        expected_total: expected,
                        resumed: true,
                    };
                    let msg = format!(
                        "Incomplete transfer; resuming ({}/{})...",
                        attempt + 1,
                        job.max_attempts
                    );
                    emit_state(
                        &mut on_progress,
                        &job,
                        "downloading",
                        offset,
                        &st,
                        Some(msg),
                    );
                    tokio::time::sleep(backoff_delay(job.backoff_base, attempt)).await;
                    continue;
                }
                break;
            }
            if offset > expected {
                let actual = offset;
                remove_files(&[job.part_path, job.meta_path]);
                offset = 0;
                meta = None;
                last_err = Some(AppError::Network(format!(
                    "Downloaded update size mismatch ({} bytes vs expected {}).",
                    actual, expected
                )));
                if attempt < job.max_attempts {
                    continue;
                }
                break;
            }
        }

        let verify_st = AttemptState {
            attempt,
            expected_total: total_bytes.unwrap_or(offset),
            resumed: append,
        };
        match verify_and_promote_part(
            &job,
            offset,
            &verify_st,
            verify_fn.clone(),
            &mut on_progress,
        )
        .await
        {
            Ok(len) => return Ok(len),
            Err(err) => {
                if is_security_error(&err) {
                    return Err(err);
                }
                last_err = Some(err);
                break;
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        AppError::Network("Update download failed after multiple attempts.".to_string())
    }))
}

fn resolve_response_plan(
    resp: &reqwest::Response,
    status: StatusCode,
    content_len: Option<u64>,
    offset: u64,
    meta: Option<&StagedMeta>,
) -> Result<(bool, Option<u64>), String> {
    if status != StatusCode::PARTIAL_CONTENT {
        return Ok((false, content_len));
    }
    let cr = resp
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range)
        .filter(|c| !c.wildcard)
        .ok_or_else(|| "Invalid Content-Range header; restarting download.".to_string())?;
    let prev_total = meta.and_then(|m| m.total_bytes);
    if cr.start == offset && prev_total.is_none_or(|pt| cr.total.is_none_or(|t| t == pt)) {
        Ok((
            true,
            cr.total.or(content_len.map(|cl| offset.saturating_add(cl))),
        ))
    } else if cr.start == 0 {
        Ok((false, cr.total.or(content_len)))
    } else {
        Err("Range offset mismatch; restarting download.".to_string())
    }
}

async fn stream_body_to_file<P: FnMut(UpdaterProgressEvent)>(
    mut resp: reqwest::Response,
    job: &DownloadJob<'_>,
    offset: &mut u64,
    state: &AttemptState,
    on_progress: &mut P,
) -> Result<Option<AppError>, AppError> {
    let mut opts = tokio::fs::OpenOptions::new();
    opts.create(true);
    if state.resumed {
        opts.append(true);
    } else {
        opts.write(true).truncate(true);
    }
    let mut file = opts.open(job.part_path).await?;
    let mut last_emit = std::time::Instant::now();
    let mut stream_err = None;

    loop {
        match tokio::time::timeout(job.stall_timeout, resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let next_offset = offset.saturating_add(chunk.len() as u64);
                if next_offset > MAX_UPDATE_BYTES {
                    drop(file);
                    remove_files(&[job.part_path, job.meta_path]);
                    return Ok(Some(AppError::InvalidInput(
                        "Update download exceeded maximum allowed size.".to_string(),
                    )));
                }
                file.write_all(&chunk).await?;
                *offset = next_offset;
                if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                    last_emit = std::time::Instant::now();
                    emit_state(on_progress, job, "downloading", *offset, state, None);
                }
            }
            Ok(Ok(None)) => break,
            Ok(Err(e)) => {
                stream_err = Some(AppError::Network(format!(
                    "Download stream interrupted: {}",
                    e
                )));
                break;
            }
            Err(_) => {
                stream_err = Some(AppError::Timeout(
                    "Download stalled with no data received.".to_string(),
                ));
                break;
            }
        }
    }

    file.flush().await?;
    file.sync_all().await?;
    Ok(stream_err)
}

fn emit_state<P: FnMut(UpdaterProgressEvent)>(
    on_progress: &mut P,
    job: &DownloadJob<'_>,
    phase: &str,
    downloaded_bytes: u64,
    state: &AttemptState,
    detail: Option<String>,
) {
    on_progress(UpdaterProgressEvent {
        version: job.version.to_string(),
        phase: phase.to_string(),
        downloaded_bytes,
        total_bytes: state.expected_total,
        attempt: state.attempt,
        max_attempts: job.max_attempts,
        resumed: state.resumed,
        detail,
    });
}

pub(super) fn backoff_delay(base: Duration, attempt: usize) -> Duration {
    let factor = 1u32 << attempt.saturating_sub(1).min(4);
    base.saturating_mul(factor).min(Duration::from_secs(15))
}
