use super::download::{
    backoff_delay, download_and_verify_resumable, parse_content_range, ContentRange, DownloadJob,
};
use super::manifest::{build_updater_client, fetch_manifest_with_retry};
use super::{cache_paths, cache_stem, prune_cache_dir, sanitize_version_token, StagedMeta};
use crate::engine::error::AppError;
use reqwest::Url;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "flashcode_updater_test_{}_{}_{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn spawn_server<F>(max_conns: usize, handler: F) -> (Url, std::thread::JoinHandle<()>)
where
    F: Fn(usize, &str, &mut std::net::TcpStream) + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let url = Url::parse(&format!("http://{addr}/asset.deb")).unwrap();
    let handle = std::thread::spawn(move || {
        for idx in 0..max_conns {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let mut req_buf = [0u8; 2048];
            let n = stream.read(&mut req_buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&req_buf[..n]).to_string();
            handler(idx, &req, &mut stream);
        }
    });
    (url, handle)
}

#[test]
fn parses_content_range_headers_strictly() {
    assert_eq!(
        parse_content_range("bytes 10-19/100"),
        Some(ContentRange {
            start: 10,
            total: Some(100),
            wildcard: false,
        })
    );
    assert_eq!(
        parse_content_range("bytes */42"),
        Some(ContentRange {
            start: 0,
            total: Some(42),
            wildcard: true,
        })
    );
    assert_eq!(parse_content_range("bytes 20-10/100"), None);
    assert_eq!(parse_content_range("items 0-10/100"), None);
    assert_eq!(parse_content_range("bytes 0-5/invalid"), None);
}

#[test]
fn sanitizes_cache_paths_and_prunes_stale_versions() {
    assert_eq!(
        sanitize_version_token("../../etc/passwd"),
        ".._.._etc_passwd"
    );
    let dir = temp_dir("prune");
    let keep_stem = cache_stem("0.2.0", "https://example.com/a.deb");
    let (kp, kb, km) = cache_paths(&dir, &keep_stem);
    let old = dir.join("0.1.0-deadbeef.part");
    let prefix_collision = dir.join(format!("{keep_stem}2.part"));
    std::fs::write(&kp, b"keep").unwrap();
    std::fs::write(&kb, b"keep").unwrap();
    std::fs::write(&km, b"{}").unwrap();
    std::fs::write(&old, b"old").unwrap();
    std::fs::write(&prefix_collision, b"drop").unwrap();

    prune_cache_dir(&dir, Some(&format!("{keep_stem}.")));
    assert!(kp.exists());
    assert!(kb.exists());
    assert!(km.exists());
    assert!(!old.exists());
    assert!(!prefix_collision.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn backoff_delay_doubles_and_caps_at_fifteen_seconds() {
    let base = Duration::from_secs(1);
    assert_eq!(backoff_delay(base, 1), Duration::from_secs(1));
    assert_eq!(backoff_delay(base, 2), Duration::from_secs(2));
    assert_eq!(backoff_delay(base, 3), Duration::from_secs(4));
    assert_eq!(backoff_delay(base, 4), Duration::from_secs(8));
    assert_eq!(backoff_delay(base, 5), Duration::from_secs(15));
}

#[tokio::test]
async fn manifest_fetch_retries_transient_503_and_preserves_http_status_on_404() {
    let (retry_url, h1) = spawn_server(2, |idx, _req, stream| {
        if idx == 0 {
            let _ = write!(
                stream,
                "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
        } else {
            let body = r#"{"version":"0.2.0"}"#;
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });
    let client = build_updater_client(false).unwrap();
    let json = fetch_manifest_with_retry(&client, &[retry_url], Duration::from_secs(5), false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(json["version"], "0.2.0");
    h1.join().unwrap();

    let (missing_url, h2) = spawn_server(1, |_idx, _req, stream| {
        let _ = write!(
            stream,
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    });
    let err = fetch_manifest_with_retry(&client, &[missing_url], Duration::from_secs(5), false)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("404"), "unexpected error: {err}");
    h2.join().unwrap();
}

#[tokio::test]
async fn manifest_fetch_rejects_https_to_http_downgrade_redirect() {
    let (http_url, h) = spawn_server(1, |_idx, _req, stream| {
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
        );
    });
    let strict_client = build_updater_client(true).unwrap();
    let err = fetch_manifest_with_retry(&strict_client, &[http_url], Duration::from_secs(5), true)
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::PolicyBlocked(_)));
    drop(h);
}

#[tokio::test]
async fn download_resumes_after_truncated_transfer_and_verifies_before_promote() {
    let payload: Vec<u8> = b"0123456789abcdefghijklmnopqrstuvwxyz".to_vec();
    let payload_srv = payload.clone();
    let seen_range = Arc::new(AtomicUsize::new(0));
    let seen_range_srv = Arc::clone(&seen_range);

    let (url, handle) = spawn_server(2, move |idx, req, stream| {
        if idx == 0 {
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nETag: \"abc123\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload_srv.len()
            );
            let _ = stream.write_all(&payload_srv[..10]);
        } else {
            assert!(
                req.to_ascii_lowercase().contains("range: bytes=10-"),
                "missing Range header: {req}"
            );
            assert!(
                req.to_ascii_lowercase().contains("if-range: \"abc123\""),
                "missing If-Range header: {req}"
            );
            seen_range_srv.fetch_add(1, Ordering::SeqCst);
            let tail = &payload_srv[10..];
            let _ = write!(
                stream,
                "HTTP/1.1 206 Partial Content\r\nETag: \"abc123\"\r\nContent-Range: bytes 10-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload_srv.len() - 1,
                payload_srv.len(),
                tail.len()
            );
            let _ = stream.write_all(tail);
        }
    });

    let dir = temp_dir("resume");
    let (part, bin, meta) = cache_paths(&dir, &cache_stem("0.2.0", url.as_str()));
    let client = build_updater_client(false).unwrap();
    let expected = payload.clone();
    let phases = Arc::new(std::sync::Mutex::new(Vec::new()));
    let phases_cb = Arc::clone(&phases);

    let size = download_and_verify_resumable(
        &client,
        DownloadJob {
            url,
            version: "0.2.0",
            signature_sha256: "sig-ok",
            part_path: &part,
            bin_path: &bin,
            meta_path: &meta,
            max_attempts: 3,
            stall_timeout: Duration::from_secs(5),
            backoff_base: Duration::from_millis(10),
        },
        move |bytes| {
            if bytes == expected.as_slice() {
                Ok(())
            } else {
                Err(AppError::InvalidInput("signature mismatch".to_string()))
            }
        },
        move |evt| {
            phases_cb.lock().unwrap().push(evt.phase);
        },
    )
    .await
    .unwrap();

    assert_eq!(size, payload.len() as u64);
    assert_eq!(seen_range.load(Ordering::SeqCst), 1);
    assert_eq!(std::fs::read(&bin).unwrap(), payload);
    assert!(!part.exists());
    assert_eq!(
        phases.lock().unwrap().last().map(String::as_str),
        Some("verifying")
    );
    handle.join().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn download_purges_poisoned_cache_on_signature_failure_and_ignores_stale_meta() {
    let payload = b"bad-bytes".to_vec();
    let payload_srv = payload.clone();
    let (url, handle) = spawn_server(1, move |_idx, req, stream| {
        assert!(
            !req.to_ascii_lowercase().contains("range:"),
            "stale meta should purge .part instead of resuming: {req}"
        );
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            payload_srv.len()
        );
        let _ = stream.write_all(&payload_srv);
    });

    let dir = temp_dir("sigfail");
    let (part, bin, meta) = cache_paths(&dir, &cache_stem("0.2.0", url.as_str()));
    std::fs::write(&part, b"stale-partial").unwrap();
    std::fs::write(
        &meta,
        serde_json::to_string(&StagedMeta {
            version: "0.2.0".to_string(),
            url: url.as_str().to_string(),
            signature_sha256: "old-sig-hash".to_string(),
            etag: None,
            total_bytes: Some(100),
        })
        .unwrap(),
    )
    .unwrap();

    let client = build_updater_client(false).unwrap();
    let err = download_and_verify_resumable(
        &client,
        DownloadJob {
            url,
            version: "0.2.0",
            signature_sha256: "new-sig-hash",
            part_path: &part,
            bin_path: &bin,
            meta_path: &meta,
            max_attempts: 3,
            stall_timeout: Duration::from_secs(5),
            backoff_base: Duration::from_millis(10),
        },
        |_bytes| {
            Err(AppError::InvalidInput(
                "The signature verification failed".to_string(),
            ))
        },
        |_evt| {},
    )
    .await
    .unwrap_err();

    assert!(err.to_string().to_lowercase().contains("signature"));
    assert!(!part.exists());
    assert!(!bin.exists());
    assert!(!meta.exists());
    handle.join().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn download_handles_416_when_part_is_already_complete() {
    let payload = b"complete-payload".to_vec();
    let len = payload.len();
    let (url, handle) = spawn_server(1, move |_idx, req, stream| {
        assert!(req
            .to_ascii_lowercase()
            .contains(&format!("range: bytes={len}-")));
        let _ = write!(
            stream,
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{len}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    });

    let dir = temp_dir("range416");
    let (part, bin, meta) = cache_paths(&dir, &cache_stem("0.2.0", url.as_str()));
    std::fs::write(&part, &payload).unwrap();
    std::fs::write(
        &meta,
        serde_json::to_string(&StagedMeta {
            version: "0.2.0".to_string(),
            url: url.as_str().to_string(),
            signature_sha256: "sig-ok".to_string(),
            etag: None,
            total_bytes: Some(len as u64),
        })
        .unwrap(),
    )
    .unwrap();

    let client = build_updater_client(false).unwrap();
    let expected = payload.clone();
    let size = download_and_verify_resumable(
        &client,
        DownloadJob {
            url,
            version: "0.2.0",
            signature_sha256: "sig-ok",
            part_path: &part,
            bin_path: &bin,
            meta_path: &meta,
            max_attempts: 2,
            stall_timeout: Duration::from_secs(5),
            backoff_base: Duration::from_millis(10),
        },
        move |bytes| {
            if bytes == expected.as_slice() {
                Ok(())
            } else {
                Err(AppError::InvalidInput("signature mismatch".to_string()))
            }
        },
        |_evt| {},
    )
    .await
    .unwrap();

    assert_eq!(size, len as u64);
    assert_eq!(std::fs::read(&bin).unwrap(), payload);
    assert!(!part.exists());
    handle.join().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
