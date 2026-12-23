use super::super::repo::{is_git_available, run_git_in};
use super::fingerprint::hash_dir_entries;
use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};
use tokio::sync::Notify;

fn create_temp_dir(prefix: &str) -> PathBuf {
    let unique = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("flashcode_watcher_{}_{}", prefix, unique));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[test]
fn filters_noisy_build_and_git_object_paths_but_keeps_source_and_git_refs() {
    assert!(is_ignored_watch_path(Path::new("build/sketch.elf")));
    assert!(is_ignored_watch_path(Path::new(".flashcode/cache.json")));
    assert!(is_ignored_watch_path(Path::new(
        "node_modules/pkg/index.js"
    )));
    assert!(is_ignored_watch_path(Path::new("target/debug/app")));
    assert!(is_ignored_watch_path(Path::new(".cache/data")));
    assert!(is_ignored_watch_path(Path::new("sub/target/artifact")));
    assert!(is_ignored_watch_path(Path::new(".git/objects/ab/cdef")));
    assert!(is_ignored_watch_path(Path::new(".git/hooks/pre-commit")));
    assert!(is_ignored_watch_path(Path::new(
        ".git/logs/refs/heads/main"
    )));
    assert!(is_ignored_watch_path(Path::new(".git/index.lock")));
    assert!(is_ignored_watch_path(Path::new("sketch.ino.swp")));
    assert!(is_ignored_watch_path(Path::new("temp.tmp")));
    assert!(is_ignored_watch_path(Path::new(".DS_Store")));
    assert!(is_ignored_watch_path(Path::new("Thumbs.db")));

    assert!(!is_ignored_watch_path(Path::new("sketch.ino")));
    assert!(!is_ignored_watch_path(Path::new("src/sensor.h")));
    assert!(!is_ignored_watch_path(Path::new(".git/index")));
    assert!(!is_ignored_watch_path(Path::new(".git/HEAD")));
    assert!(!is_ignored_watch_path(Path::new(".git/refs/heads/main")));
}

#[test]
fn virtual_sketch_dir_is_detected_cleanly() {
    assert!(is_virtual_sketch_dir("builtin/01.Basics/Blink"));
    assert!(is_virtual_sketch_dir("builtin\\02.Digital\\Button"));
    assert!(!is_virtual_sketch_dir("/tmp/my_sketch"));
    assert!(!is_virtual_sketch_dir("C:\\Users\\dev\\Arduino\\Blink"));
}

#[test]
fn directory_fingerprint_is_stable_and_ignores_noisy_subtrees() {
    let dir = create_temp_dir("fp_stability");
    fs::write(dir.join("main.ino"), "void setup() {}\n").unwrap();
    let baseline = hash_dir_entries(&dir);
    assert_eq!(hash_dir_entries(&dir), baseline);

    fs::create_dir_all(dir.join("target")).unwrap();
    fs::write(dir.join("target/noise.o"), "ignored").unwrap();
    assert_eq!(hash_dir_entries(&dir), baseline);

    fs::write(dir.join("sensor.h"), "#pragma once\n").unwrap();
    assert_ne!(hash_dir_entries(&dir), baseline);

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn watcher_detects_real_file_and_git_changes_and_stops_cleanly() {
    if !is_git_available().await {
        return;
    }
    let dir = create_temp_dir("realtime");
    let dir_str = dir.to_string_lossy().to_string();

    let _ = run_git_in(&dir, &["init"], 5, None).await;
    let _ = run_git_in(
        &dir,
        &["config", "user.email", "test@flashcode.local"],
        5,
        None,
    )
    .await;
    let _ = run_git_in(&dir, &["config", "user.name", "FlashCode Test"], 5, None).await;
    fs::write(dir.join("main.ino"), "void setup() {}\nvoid loop() {}\n").unwrap();

    let events = Arc::new(std::sync::Mutex::new(Vec::<GitWorkspaceChangedEvent>::new()));
    let notify = Arc::new(Notify::new());

    let manager = Arc::new(GitWatcherManager::new());
    manager.set_test_sink(Some({
        let events = Arc::clone(&events);
        let notify = Arc::clone(&notify);
        Arc::new(move |ev| {
            events.lock().unwrap().push(ev);
            notify.notify_waiters();
        })
    }));

    let status = manager.watch_workspace("main", &dir_str, None).await;
    assert!(status.watching);

    // Give the watcher task a brief moment to attach OS watches
    tokio::time::sleep(Duration::from_millis(80)).await;

    // Modify file on disk externally -> expect a real-time event
    fs::write(
        dir.join("main.ino"),
        "void setup() { pinMode(13, OUTPUT); }\nvoid loop() {}\n",
    )
    .unwrap();

    let got_first = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if !events.lock().unwrap().is_empty() {
                break;
            }
            notify.notified().await;
        }
    })
    .await;
    assert!(got_first.is_ok(), "expected watcher event on file edit");

    // Stage and commit externally -> expect another real-time event
    let before_git_count = events.lock().unwrap().len();
    let _ = run_git_in(&dir, &["add", "main.ino"], 5, None).await;
    let _ = run_git_in(&dir, &["commit", "-m", "init"], 5, None).await;
    let got_git = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if events.lock().unwrap().len() > before_git_count {
                break;
            }
            notify.notified().await;
        }
    })
    .await;
    assert!(got_git.is_ok(), "expected watcher event on git commit");

    // Unwatch window (simulating closing sketch/folder) -> must emit no more events
    let count_before_unwatch = events.lock().unwrap().len();
    let stop_status = manager.watch_workspace("main", "", None).await;
    assert!(!stop_status.watching);

    fs::write(dir.join("after_close.h"), "#pragma once\n").unwrap();
    tokio::time::sleep(Duration::from_millis(350)).await;
    assert_eq!(
        events.lock().unwrap().len(),
        count_before_unwatch,
        "unwatched workspace must not emit stale events after close"
    );

    manager.shutdown().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn watcher_debounces_rapid_notifications_into_single_event() {
    let dir = create_temp_dir("debounce");
    let dir_str = dir.to_string_lossy().to_string();
    fs::write(dir.join("main.ino"), "void setup() {}\n").unwrap();

    let events = Arc::new(std::sync::Mutex::new(Vec::<GitWorkspaceChangedEvent>::new()));
    let notify = Arc::new(Notify::new());

    let manager = Arc::new(GitWatcherManager::new());
    manager.set_test_sink(Some({
        let events = Arc::clone(&events);
        let notify = Arc::clone(&notify);
        Arc::new(move |ev| {
            events.lock().unwrap().push(ev);
            notify.notify_waiters();
        })
    }));

    let status = manager.watch_workspace("main", &dir_str, None).await;
    assert!(status.watching);
    tokio::time::sleep(Duration::from_millis(50)).await;

    fs::write(dir.join("main.ino"), "void setup() { /* burst */ }\n").unwrap();
    manager.notify_path_changed(&dir_str, "burst-1").await;
    manager.notify_path_changed(&dir_str, "burst-2").await;
    manager.notify_path_changed(&dir_str, "burst-3").await;

    let got_event = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if !events.lock().unwrap().is_empty() {
                break;
            }
            notify.notified().await;
        }
    })
    .await;
    assert!(got_event.is_ok(), "expected debounced watcher event");
    tokio::time::sleep(Duration::from_millis(250)).await;

    {
        let captured = events.lock().unwrap();
        assert_eq!(captured.len(), 1, "expected burst to coalesce into 1 event");
        assert_eq!(captured[0].reason, "burst-3");
    }

    manager.shutdown().await;
    let _ = fs::remove_dir_all(&dir);
}
