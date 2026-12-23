use super::archives::compute_file_sha256;
use super::jobs::{
    load_persisted_jobs_from, save_persisted_jobs_to, snapshot_ordered_jobs, CoreInstallJob,
};
use crate::engine::toolchain::state::QueueState;
use std::collections::HashMap;
use std::fs;

#[test]
fn install_queue_roundtrips_and_clears_on_empty() {
    let path = std::env::temp_dir().join(format!("fc_queue_test_{}.json", std::process::id()));
    let _ = fs::remove_file(&path);
    let jobs = vec![
        CoreInstallJob {
            platform_id: "arduino:avr".to_string(),
            version: None,
            sketch_dir: None,
            fqbn: None,
            allow_upgrade: false,
            paused: false,
            last_error: None,
        },
        CoreInstallJob {
            platform_id: "esp32:esp32".to_string(),
            version: Some("3.3.7".to_string()),
            sketch_dir: None,
            fqbn: None,
            allow_upgrade: false,
            paused: false,
            last_error: None,
        },
    ];
    save_persisted_jobs_to(&path, &jobs);
    let loaded = load_persisted_jobs_from(&path);
    assert_eq!(loaded, jobs);

    save_persisted_jobs_to(&path, &[]);
    assert!(!path.exists());
}

#[test]
fn sha256_verification_matches_expected_digest() {
    let p = std::env::temp_dir().join(format!("fc_sha_test_{}.bin", std::process::id()));
    fs::write(&p, b"flashcode-range-test").unwrap();
    let digest = compute_file_sha256(&p).unwrap();
    assert_eq!(digest.len(), 64);
    assert_eq!(
        digest,
        "600eea947ef6b1114f8e20beb46024a30ed9717353c9f0c3d11436067e8255c7"
    );
    let _ = fs::remove_file(&p);
}

#[test]
fn snapshot_ordered_jobs_places_active_job_first() {
    let state = QueueState {
        jobs: vec![
            CoreInstallJob {
                platform_id: "arduino:avr".to_string(),
                version: None,
                sketch_dir: None,
                fqbn: None,
                allow_upgrade: false,
                paused: false,
                last_error: None,
            },
            CoreInstallJob {
                platform_id: "esp32:esp32".to_string(),
                version: Some("3.0.7".to_string()),
                sketch_dir: None,
                fqbn: None,
                allow_upgrade: false,
                paused: false,
                last_error: None,
            },
        ],
        active_id: Some("esp32:esp32".to_string()),
        worker_running: true,
        waiters: HashMap::new(),
        progress: HashMap::new(),
    };
    let snap = snapshot_ordered_jobs(&state);
    let ids: Vec<&str> = snap.iter().map(|j| j.platform_id.as_str()).collect();
    assert_eq!(ids, vec!["esp32:esp32", "arduino:avr"]);
}

#[test]
fn save_persisted_jobs_leaves_no_tmp_file() {
    let dir = std::env::temp_dir().join(format!("fc_queue_tmp_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let path = dir.join("install-queue.json");
    let jobs = vec![CoreInstallJob {
        platform_id: "arduino:avr".to_string(),
        version: None,
        sketch_dir: None,
        fqbn: None,
        allow_upgrade: false,
        paused: false,
        last_error: None,
    }];
    save_persisted_jobs_to(&path, &jobs);
    let entries: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec!["install-queue.json".to_string()]);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn enqueue_and_wait_returns_immediately_when_pre_cancelled() {
    use super::queue::enqueue_and_wait;
    use crate::engine::process::ProcessCancel;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    let state = Arc::new(ToolchainRuntimeState::new());
    let jobs_before = state.queue_state.lock().await.jobs.clone();
    let waiters_before = state.queue_state.lock().await.waiters.len();
    let flag = Arc::new(AtomicBool::new(true));
    let cancel = ProcessCancel::from_flag(flag);
    let err = enqueue_and_wait(
        Arc::clone(&state),
        CoreInstallJob {
            platform_id: "testvendor:pre_cancelled".to_string(),
            version: None,
            sketch_dir: None,
            fqbn: None,
            allow_upgrade: false,
            paused: false,
            last_error: None,
        },
        None,
        &cancel,
    )
    .await
    .unwrap_err();
    assert_eq!(err, "Compilation cancelled.");
    let st = state.queue_state.lock().await;
    assert_eq!(st.jobs, jobs_before);
    assert_eq!(st.waiters.len(), waiters_before);
}

#[tokio::test]
async fn enqueue_and_wait_cancel_pauses_and_retains_sole_waiter_only() {
    use super::queue::{enqueue_and_wait, enqueue_background_if_missing, CoreQueueStatus};
    use crate::engine::process::ProcessCancel;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use tokio::sync::Notify;

    let make_job = |id: &str| CoreInstallJob {
        platform_id: id.to_string(),
        version: None,
        sketch_dir: None,
        fqbn: None,
        allow_upgrade: false,
        paused: false,
        last_error: None,
    };
    let active_id = "testvendor:cancel_active";
    let queued_id = "testvendor:cancel_queued";
    let qpath = crate::engine::platform::managed_install_queue_path();
    let saved_jobs = super::jobs::load_persisted_jobs_from(&qpath);
    let state = Arc::new(ToolchainRuntimeState::new());
    {
        let mut st = state.queue_state.lock().await;
        st.worker_running = true;
        st.active_id = Some(active_id.to_string());
        st.jobs
            .retain(|j| j.platform_id != active_id && j.platform_id != queued_id);
        st.jobs.push(make_job(active_id));
        st.jobs.push(make_job(queued_id));
    }

    let wait_cancel = |id: &'static str, st: Arc<ToolchainRuntimeState>| {
        let f = Arc::new(AtomicBool::new(false));
        let n = Arc::new(Notify::new());
        let c = ProcessCancel::from_flag(Arc::clone(&f)).with_notify(Arc::clone(&n));
        let t = tokio::spawn(async move { enqueue_and_wait(st, make_job(id), None, &c).await });
        (f, n, t)
    };

    let (other_tx, _other_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    state
        .queue_state
        .lock()
        .await
        .waiters
        .entry(active_id.to_string())
        .or_default()
        .push(other_tx);
    let (f1, n1, t1) = wait_cancel(active_id, Arc::clone(&state));
    tokio::task::yield_now().await;
    f1.store(true, Ordering::SeqCst);
    n1.notify_waiters();
    assert_eq!(t1.await.unwrap().unwrap_err(), "Compilation cancelled.");
    // Another waiter is still attached, so the shared core install must not pause or cancel.
    assert!(!state.is_core_install_cancelled() && !state.is_core_install_paused());

    // Cancelling a queued sole waiter pauses and retains it without interrupting the active job.
    let (f2, n2, t2) = wait_cancel(queued_id, Arc::clone(&state));
    tokio::task::yield_now().await;
    f2.store(true, Ordering::SeqCst);
    n2.notify_waiters();
    assert_eq!(t2.await.unwrap().unwrap_err(), "Compilation cancelled.");
    assert!(!state.is_core_install_paused());
    assert!(state
        .queue_state
        .lock()
        .await
        .jobs
        .iter()
        .any(|j| j.platform_id == queued_id && j.paused));
    assert_eq!(
        enqueue_background_if_missing(Arc::clone(&state), queued_id.into(), None, None).await,
        CoreQueueStatus::Paused
    );

    // Dropping the other waiter makes this the sole waiter: cancelling pauses and retains the active job.
    drop(_other_rx);
    let (f3, n3, t3) = wait_cancel(active_id, Arc::clone(&state));
    tokio::task::yield_now().await;
    f3.store(true, Ordering::SeqCst);
    n3.notify_waiters();
    assert_eq!(t3.await.unwrap().unwrap_err(), "Compilation cancelled.");
    assert!(state.is_core_install_paused());
    assert!(state
        .queue_state
        .lock()
        .await
        .jobs
        .iter()
        .any(|j| j.platform_id == active_id && j.paused));
    assert_eq!(
        enqueue_background_if_missing(Arc::clone(&state), active_id.into(), None, None).await,
        CoreQueueStatus::Paused
    );
    {
        let mut st = state.queue_state.lock().await;
        if let Some(j) = st.jobs.iter_mut().find(|j| j.platform_id == queued_id) {
            j.last_error = Some("net error".to_string());
        }
    }
    assert_eq!(
        enqueue_background_if_missing(Arc::clone(&state), queued_id.into(), None, None).await,
        CoreQueueStatus::Started
    );
    assert_eq!(
        enqueue_background_if_missing(Arc::clone(&state), queued_id.into(), None, None).await,
        CoreQueueStatus::AlreadyActive
    );
    save_persisted_jobs_to(&qpath, &saved_jobs);
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn archive_index_selects_highest_stable_version_and_rejects_traversal_names() {
    use super::archive_index::{collect_archives_from_index, is_safe_archive_file_name};

    assert!(is_safe_archive_file_name("esp32-core-4.0.0.zip"));
    assert!(is_safe_archive_file_name("xtensa..tool.tar.gz"));
    for bad in [
        "",
        ".",
        "..",
        "../evil.zip",
        "a/b.zip",
        "a\\b.zip",
        "a\0b.zip",
    ] {
        assert!(
            !is_safe_archive_file_name(bad),
            "expected reject for {:?}",
            bad
        );
    }

    let index = serde_json::json!({
        "packages": [{
            "name": "esp32",
            "platforms": [
                {
                    "architecture": "esp32",
                    "version": "3.3.12",
                    "url": "https://example.com/3.3.12.zip",
                    "archiveFileName": "esp32-3.3.12.zip"
                },
                {
                    "architecture": "esp32",
                    "version": "4.1.0-alpha",
                    "url": "https://example.com/4.1.0-alpha.zip",
                    "archiveFileName": "esp32-4.1.0-alpha.zip"
                },
                {
                    "architecture": "esp32",
                    "version": "4.0.0",
                    "url": "https://example.com/4.0.0.zip",
                    "archiveFileName": "esp32-4.0.0.zip",
                    "toolsDependencies": [
                        { "packager": "esp32", "name": "evil", "version": "1.0.0" }
                    ]
                },
                {
                    "architecture": "esp32",
                    "version": "3.3.13",
                    "url": "https://example.com/3.3.13.zip",
                    "archiveFileName": "esp32-3.3.13.zip"
                }
            ],
            "tools": [{
                "name": "evil",
                "version": "1.0.0",
                "systems": [{
                    "host": "x86_64-linux-gnu",
                    "url": "https://example.com/evil.zip",
                    "archiveFileName": "../evil.zip"
                }]
            }]
        }]
    });

    let (ver, specs) = collect_archives_from_index(&index, "esp32", "esp32", None).unwrap();
    assert_eq!(ver, "4.0.0");
    assert_eq!(specs.len(), 1);
    assert_eq!(specs[0].file_name, "esp32-4.0.0.zip");

    let (pinned, _) =
        collect_archives_from_index(&index, "esp32", "esp32", Some("4.1.0-alpha")).unwrap();
    assert_eq!(pinned, "4.1.0-alpha");
}

#[test]
fn parse_content_range_start_validates_bytes_header() {
    use super::archives::parse_content_range_start;

    assert_eq!(
        parse_content_range_start(Some("bytes 100-199/200")),
        Some(100)
    );
    assert_eq!(parse_content_range_start(Some("Bytes 0-9/*")), Some(0));
    assert_eq!(parse_content_range_start(Some("items 0-9/10")), None);
    assert_eq!(parse_content_range_start(Some("bytes */200")), None);
    assert_eq!(parse_content_range_start(Some("bytes abc-9/10")), None);
    assert_eq!(parse_content_range_start(None), None);
}

async fn spawn_mock_http<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
where
    F: Fn(usize, String) -> Vec<u8> + Send + Sync + 'static,
{
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = std::sync::Arc::new(handler);
    let task = tokio::spawn(async move {
        let mut req_idx = 0usize;
        while let Ok((mut sock, _)) = listener.accept().await {
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).into_owned();
            let resp = handler(req_idx, req);
            req_idx += 1;
            let _ = sock.write_all(&resp).await;
            let _ = sock.shutdown().await;
        }
    });
    (format!("http://{}/archive.bin", addr), task)
}

#[tokio::test]
async fn download_archive_resumes_after_truncated_eof_and_bad_range() {
    use super::archive_index::ArchiveDownloadSpec;
    use super::archives::download_archive_with_resume;
    use crate::engine::http::shared_local_http_client;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::time::Duration;

    let payload = b"0123456789ABCDEF0123456789ABCDEF".to_vec();
    let half = payload.len() / 2;
    let payload_for_srv = payload.clone();
    let (url, srv) = spawn_mock_http(move |idx, req| {
        if idx == 0 {
            assert!(!req.to_ascii_lowercase().contains("range:"));
            let mut r = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload_for_srv.len()
            )
            .into_bytes();
            r.extend_from_slice(&payload_for_srv[..half]);
            r
        } else {
            assert!(req.to_ascii_lowercase().contains(&format!("range: bytes={}-", half)));
            let mut r = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                half,
                payload_for_srv.len() - 1,
                payload_for_srv.len(),
                payload_for_srv.len() - half
            )
            .into_bytes();
            r.extend_from_slice(&payload_for_srv[half..]);
            r
        }
    })
    .await;

    let dir = std::env::temp_dir().join(format!("fc_dl_resume_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let spec = ArchiveDownloadSpec {
        url,
        file_name: "pkg.bin".to_string(),
        expected_sha256: Some(sha256_hex(&payload)),
        expected_size: Some(payload.len() as u64),
    };
    let state = ToolchainRuntimeState::new();
    download_archive_with_resume(
        &state,
        shared_local_http_client(),
        &spec,
        &dir,
        "esp32:esp32",
        (0, 1),
        None,
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    srv.abort();
    assert_eq!(fs::read(dir.join("pkg.bin")).unwrap(), payload);
    assert!(!dir.join("pkg.bin.part").exists());

    // Mismatched Content-Range discards corrupt .part and restarts cleanly from byte 0.
    let bad_payload = b"FRESH-CLEAN-PAYLOAD".to_vec();
    let bp = bad_payload.clone();
    let (url2, srv2) = spawn_mock_http(move |idx, req| {
        if idx == 0 {
            assert!(req.to_ascii_lowercase().contains("range: bytes=4-"));
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-18/19\r\nContent-Length: 4\r\nConnection: close\r\n\r\nXXXX".to_vec()
        } else {
            assert!(!req.to_ascii_lowercase().contains("range:"));
            let mut r = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bp.len()
            )
            .into_bytes();
            r.extend_from_slice(&bp);
            r
        }
    })
    .await;
    fs::write(dir.join("bad.bin.part"), b"JUNK").unwrap();
    let spec2 = ArchiveDownloadSpec {
        url: url2,
        file_name: "bad.bin".to_string(),
        expected_sha256: Some(sha256_hex(&bad_payload)),
        expected_size: Some(bad_payload.len() as u64),
    };
    download_archive_with_resume(
        &state,
        shared_local_http_client(),
        &spec2,
        &dir,
        "esp32:esp32",
        (0, 1),
        None,
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    srv2.abort();
    assert_eq!(fs::read(dir.join("bad.bin")).unwrap(), bad_payload);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn download_archive_handles_complete_part_416_retry_503_and_404() {
    use super::archive_index::ArchiveDownloadSpec;
    use super::archives::download_archive_with_resume;
    use crate::engine::http::shared_local_http_client;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    let dir = std::env::temp_dir().join(format!("fc_dl_edge_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let state = ToolchainRuntimeState::new();

    // 1. Complete .part matching expected_size & sha256 promotes with zero HTTP calls.
    let data = b"already-complete".to_vec();
    fs::write(dir.join("done.bin.part"), &data).unwrap();
    let spec_done = ArchiveDownloadSpec {
        url: "http://127.0.0.1:1/never".to_string(),
        file_name: "done.bin".to_string(),
        expected_sha256: Some(sha256_hex(&data)),
        expected_size: Some(data.len() as u64),
    };
    download_archive_with_resume(
        &state,
        shared_local_http_client(),
        &spec_done,
        &dir,
        "esp32:esp32",
        (0, 1),
        None,
        Duration::from_secs(2),
    )
    .await
    .unwrap();
    assert_eq!(fs::read(dir.join("done.bin")).unwrap(), data);

    // 2. HTTP 416 clears stale .part and retries fresh; HTTP 503 retries and succeeds.
    let body = b"recovered-body".to_vec();
    let b1 = body.clone();
    let (url_416, srv_416) = spawn_mock_http(move |idx, _| match idx {
        0 => {
            b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_vec()
        }
        1 => b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            .to_vec(),
        _ => {
            let mut r = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                b1.len()
            )
            .into_bytes();
            r.extend_from_slice(&b1);
            r
        }
    })
    .await;
    fs::write(dir.join("retry.bin.part"), b"stale").unwrap();
    let spec_retry = ArchiveDownloadSpec {
        url: url_416,
        file_name: "retry.bin".to_string(),
        expected_sha256: Some(sha256_hex(&body)),
        expected_size: None,
    };
    download_archive_with_resume(
        &state,
        shared_local_http_client(),
        &spec_retry,
        &dir,
        "esp32:esp32",
        (0, 1),
        None,
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    srv_416.abort();
    assert_eq!(fs::read(dir.join("retry.bin")).unwrap(), body);

    // 3. Permanent HTTP 404 stops after exactly 1 request.
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_srv = Arc::clone(&hits);
    let (url_404, srv_404) = spawn_mock_http(move |_, _| {
        hits_srv.fetch_add(1, Ordering::SeqCst);
        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
    })
    .await;
    let spec_404 = ArchiveDownloadSpec {
        url: url_404,
        file_name: "missing.bin".to_string(),
        expected_sha256: None,
        expected_size: None,
    };
    assert!(download_archive_with_resume(
        &state,
        shared_local_http_client(),
        &spec_404,
        &dir,
        "esp32:esp32",
        (0, 1),
        None,
        Duration::from_secs(5),
    )
    .await
    .is_err());
    srv_404.abort();
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    let _ = fs::remove_dir_all(&dir);
}
