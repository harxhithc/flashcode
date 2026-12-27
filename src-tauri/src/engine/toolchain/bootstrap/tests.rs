use super::managed_config::{build_managed_yaml, parse_existing_additional_urls};
use super::starter_libs::{extract_library_zip_safe, seed_starter_libraries_to};
use super::DEFAULT_BOARD_URLS;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;

#[test]
fn managed_yaml_includes_defaults_and_preserves_custom_urls() {
    let data = PathBuf::from("/tmp/arduino15");
    let user = PathBuf::from("/tmp/Arduino");
    let mut urls = vec!["https://example.com/custom_index.json".to_string()];
    for d in DEFAULT_BOARD_URLS {
        urls.push((*d).to_string());
    }
    let yaml = build_managed_yaml(&data, &user, &urls);
    assert!(yaml.contains("https://example.com/custom_index.json"));
    assert!(yaml.contains("package_esp32_index.json"));
    assert!(yaml.contains("enable_unsafe_install: true"));
    let parsed = parse_existing_additional_urls(&yaml);
    assert_eq!(parsed.len(), 1 + DEFAULT_BOARD_URLS.len());
}

#[test]
fn starter_library_seeder_extracts_once_and_never_clobbers_existing() {
    let root = std::env::temp_dir().join(format!("fc_starter_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let starter_dir = root.join("starter");
    let libs_dir = root.join("Arduino").join("libraries");
    let marker = root.join("config").join(".starter-libs-v2");
    fs::create_dir_all(&starter_dir).unwrap();
    fs::create_dir_all(libs_dir.join("DemoLib")).unwrap();
    fs::write(libs_dir.join("DemoLib").join("custom.txt"), "keep").unwrap();

    let zip_path = starter_dir.join("NewLib.zip");
    {
        let f = File::create(&zip_path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("NewLib-1.0.0/library.properties", opts)
            .unwrap();
        zw.write_all(b"name=NewLib\nversion=1.0.0\n").unwrap();
        zw.finish().unwrap();
    }
    fs::write(
        starter_dir.join("manifest.json"),
        r#"{"libraries":[{"name":"DemoLib","folderName":"DemoLib","zipFile":"DemoLib.zip"},{"name":"NewLib","folderName":"NewLib","zipFile":"NewLib.zip"}]}"#,
    )
    .unwrap();

    assert!(seed_starter_libraries_to(&starter_dir, &libs_dir, &marker).unwrap());
    assert_eq!(
        fs::read_to_string(libs_dir.join("DemoLib").join("custom.txt")).unwrap(),
        "keep"
    );
    assert!(libs_dir.join("NewLib").join("library.properties").is_file());

    // Second run must be a no-op even if user deletes NewLib
    assert_eq!(fs::read_to_string(&marker).unwrap(), "v2\n");
    fs::remove_dir_all(libs_dir.join("NewLib")).unwrap();
    assert!(!seed_starter_libraries_to(&starter_dir, &libs_dir, &marker).unwrap());
    assert!(!libs_dir.join("NewLib").exists());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn single_pass_zip_extract_strips_shared_root_and_rejects_mixed_or_traversal() {
    let root = std::env::temp_dir().join(format!("fc_single_pass_zip_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let opts = zip::write::SimpleFileOptions::default();

    let write_zip = |name: &str, entries: &[(&str, &[u8])]| {
        let p = root.join(name);
        let f = File::create(&p).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        for (entry_name, content) in entries {
            zw.start_file(*entry_name, opts).unwrap();
            zw.write_all(content).unwrap();
        }
        zw.finish().unwrap();
        p
    };

    // 1. Empty zip fails
    let empty = write_zip("empty.zip", &[]);
    assert!(extract_library_zip_safe(&empty, &root.join("out_empty"))
        .unwrap_err()
        .contains("is empty"));

    // 2. Single shared root is stripped
    let single = write_zip(
        "single.zip",
        &[
            ("Pkg-1.2.3/library.properties", b"name=Pkg"),
            ("Pkg-1.2.3/src/Pkg.h", b"// h"),
        ],
    );
    let out_single = root.join("out_single");
    extract_library_zip_safe(&single, &out_single).unwrap();
    assert!(out_single.join("library.properties").is_file());
    assert!(out_single.join("src").join("Pkg.h").is_file());

    // 3. Multiple top-level roots are preserved without stripping
    let multi = write_zip(
        "multi.zip",
        &[("src/A.h", b"a"), ("examples/E/E.ino", b"e")],
    );
    let out_multi = root.join("out_multi");
    extract_library_zip_safe(&multi, &out_multi).unwrap();
    assert!(out_multi.join("src").join("A.h").is_file());
    assert!(out_multi.join("examples").join("E").join("E.ino").is_file());

    // 4. Traversal / absolute / backslash traversal entries are rejected before extraction
    for (idx, bad_name) in ["Pkg/../escape.txt", "/etc/passwd", "Pkg\\..\\escape.txt"]
        .iter()
        .enumerate()
    {
        let bad = write_zip(
            &format!("bad_{}.zip", idx),
            &[("ok/file.txt", b"ok"), (bad_name, b"evil")],
        );
        let dest = root.join(format!("out_bad_{}", idx));
        let err = extract_library_zip_safe(&bad, &dest).unwrap_err();
        assert!(
            err.contains("Unsafe path"),
            "expected reject for {}",
            bad_name
        );
        assert!(!dest.exists(), "must not extract any file on unsafe zip");
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn starter_library_extractor_rejects_zip_slip_paths() {
    let root = std::env::temp_dir().join(format!("fc_zip_slip_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let zip_path = root.join("evil.zip");
    {
        let f = File::create(&zip_path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("../escape.txt", opts).unwrap();
        zw.write_all(b"pwned").unwrap();
        zw.finish().unwrap();
    }
    let dest = root.join("dest");
    let err = extract_library_zip_safe(&zip_path, &dest).unwrap_err();
    assert!(err.contains("Unsafe path"));
    assert!(!root.join("escape.txt").exists());
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn installed_core_cache_hits_and_explicit_invalidation_forces_refresh() {
    use super::status::get_installed_cores_cached_with;
    use crate::engine::toolchain::cores::BoardCoreInfo;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let state = ToolchainRuntimeState::new();
    let cli = PathBuf::from("/nonexistent-test-arduino-cli");
    let spawns = Arc::new(AtomicUsize::new(0));

    let make_core = || {
        vec![BoardCoreInfo {
            id: "arduino:avr".into(),
            name: "Arduino AVR Boards".into(),
            installed_version: Some("1.8.8".into()),
            latest_version: Some("1.8.8".into()),
            is_installed: true,
            maintainer: Some("Arduino".into()),
        }]
    };

    let s1 = Arc::clone(&spawns);
    let r1 = get_installed_cores_cached_with(&state, &cli, true, || async move {
        s1.fetch_add(1, Ordering::SeqCst);
        Ok(make_core())
    })
    .await
    .unwrap();
    assert_eq!(r1.len(), 1);
    assert_eq!(spawns.load(Ordering::SeqCst), 1);

    let s2 = Arc::clone(&spawns);
    let r2 = get_installed_cores_cached_with(&state, &cli, true, || async move {
        s2.fetch_add(1, Ordering::SeqCst);
        Ok(make_core())
    })
    .await
    .unwrap();
    assert_eq!(r2[0].id, "arduino:avr");
    assert_eq!(spawns.load(Ordering::SeqCst), 1);

    state.invalidate_installed_cores();
    let s3 = Arc::clone(&spawns);
    let _ = get_installed_cores_cached_with(&state, &cli, true, || async move {
        s3.fetch_add(1, Ordering::SeqCst);
        Ok(make_core())
    })
    .await
    .unwrap();
    assert_eq!(spawns.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn installed_core_cache_does_not_cache_transient_cli_errors() {
    use super::status::get_installed_cores_cached_with;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let state = ToolchainRuntimeState::new();
    let cli = PathBuf::from("/nonexistent-test-arduino-cli");
    let spawns = Arc::new(AtomicUsize::new(0));

    let s1 = Arc::clone(&spawns);
    let err = get_installed_cores_cached_with(&state, &cli, true, || async move {
        s1.fetch_add(1, Ordering::SeqCst);
        Err("boom".to_string())
    })
    .await
    .unwrap_err();
    assert_eq!(err, "boom");

    let s2 = Arc::clone(&spawns);
    let cores = get_installed_cores_cached_with(&state, &cli, true, || async move {
        s2.fetch_add(1, Ordering::SeqCst);
        Ok(Vec::new())
    })
    .await
    .unwrap();
    assert!(cores.is_empty());
    assert_eq!(spawns.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn installed_core_cache_single_flight_dedups_concurrent_callers() {
    use super::status::get_installed_cores_cached_with;
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    let state = Arc::new(ToolchainRuntimeState::new());
    let cli = PathBuf::from("/nonexistent-test-arduino-cli");
    let spawns = Arc::new(AtomicUsize::new(0));

    let run_one = || {
        let st = Arc::clone(&state);
        let c = cli.clone();
        let sp = Arc::clone(&spawns);
        tokio::spawn(async move {
            get_installed_cores_cached_with(&st, &c, true, || async move {
                sp.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(25)).await;
                Ok(Vec::new())
            })
            .await
            .unwrap()
        })
    };

    let (a, b) = tokio::join!(run_one(), run_one());
    assert!(a.unwrap().is_empty());
    assert!(b.unwrap().is_empty());
    assert_eq!(spawns.load(Ordering::SeqCst), 1);
}

#[test]
fn packages_hardware_digest_invalidates_on_vendor_arch_upgrade() {
    use crate::engine::toolchain::state::digest_packages_subdir_in_roots;

    let root = std::env::temp_dir().join(format!("fc_pkg_digest_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let old_ver = root
        .join("packages")
        .join("esp32")
        .join("hardware")
        .join("esp32")
        .join("3.3.7");
    fs::create_dir_all(&old_ver).unwrap();
    fs::write(old_ver.join("platform.txt"), "version=3.3.7\n").unwrap();

    let d1 =
        digest_packages_subdir_in_roots(std::slice::from_ref(&root), "hardware", "platform.txt");
    let d2 =
        digest_packages_subdir_in_roots(std::slice::from_ref(&root), "hardware", "platform.txt");
    assert_eq!(d1, d2);

    // Replace nested version dir without touching top-level `packages/` directory.
    let new_ver = old_ver.parent().unwrap().join("4.0.0");
    fs::remove_dir_all(&old_ver).unwrap();
    fs::create_dir_all(&new_ver).unwrap();
    fs::write(new_ver.join("platform.txt"), "version=4.0.0\n").unwrap();

    let d3 =
        digest_packages_subdir_in_roots(std::slice::from_ref(&root), "hardware", "platform.txt");
    assert_ne!(d1, d3);
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn check_core_for_upload_handles_ready_fail_closed_air_gapped_and_queue_states() {
    use super::status::{check_core_for_upload_with, CoreUploadCheck, UPLOAD_STOPPED_PREFIX};
    use crate::engine::platform::managed_install_queue_path;
    use crate::engine::process::ProcessCancel;
    use crate::engine::toolchain::install_queue::load_persisted_jobs_from;
    use crate::engine::toolchain::state::{JobProgress, ToolchainRuntimeState};
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    let qpath = managed_install_queue_path();
    let saved_jobs = load_persisted_jobs_from(&qpath);
    let state = Arc::new(ToolchainRuntimeState::new());
    let platform_id = "testupload:esp32";
    let fqbn = "testupload:esp32:cam";
    {
        let mut st = state.queue_state.lock().await;
        st.worker_running = true;
        st.jobs.retain(|j| j.platform_id != platform_id);
    }

    let cancelled = ProcessCancel::from_flag(Arc::new(AtomicBool::new(true)));
    assert_eq!(
        check_core_for_upload_with(
            Arc::clone(&state),
            fqbn,
            None,
            &cancelled,
            || async { panic!("must not query cores when pre-cancelled") },
            || async { panic!("must not read policy when pre-cancelled") },
        )
        .await,
        CoreUploadCheck::Cancelled
    );

    let live = ProcessCancel::none();
    for bad in ["esp32", ":esp32", "esp32:"] {
        assert_eq!(
            check_core_for_upload_with(
                Arc::clone(&state),
                bad,
                None,
                &live,
                || async { Err("should skip".into()) },
                || async { true },
            )
            .await,
            CoreUploadCheck::Ready
        );
    }

    assert_eq!(
        check_core_for_upload_with(
            Arc::clone(&state),
            fqbn,
            None,
            &live,
            || async { Ok(vec![platform_id.to_string()]) },
            || async { panic!("must not read policy when core is installed") },
        )
        .await,
        CoreUploadCheck::Ready
    );

    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Err("core list failed".into()) },
        || async { false },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(is_error);
            assert!(message.starts_with(UPLOAD_STOPPED_PREFIX));
            assert!(message.contains("core list failed"));
        }
        other => panic!("expected Stopped error, got {:?}", other),
    }

    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Ok(vec![]) },
        || async { true },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(is_error);
            assert!(message.contains("Air-Gapped Mode"));
        }
        other => panic!("expected air-gapped stop, got {:?}", other),
    }
    assert!(
        !state
            .queue_state
            .lock()
            .await
            .jobs
            .iter()
            .any(|j| j.platform_id == platform_id),
        "air-gapped check must not enqueue a download"
    );

    // 1. Missing core enqueues in background and stops immediately.
    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Ok(vec![]) },
        || async { false },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(!is_error);
            assert!(message.contains("Started downloading"));
        }
        other => panic!("expected Started stop, got {:?}", other),
    }

    // 2. Active download includes percentage when available.
    state.queue_state.lock().await.progress.insert(
        platform_id.to_string(),
        JobProgress {
            pct: 23,
            message: "downloading".into(),
        },
    );
    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Ok(vec![]) },
        || async { false },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(!is_error);
            assert!(message.contains("(23%)"));
        }
        other => panic!("expected AlreadyActive stop, got {:?}", other),
    }

    // 3. Paused download stays paused and instructs user to resume.
    {
        let mut st = state.queue_state.lock().await;
        if let Some(j) = st.jobs.iter_mut().find(|j| j.platform_id == platform_id) {
            j.paused = true;
        }
    }
    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Ok(vec![]) },
        || async { false },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(!is_error);
            assert!(message.contains("paused"));
        }
        other => panic!("expected Paused stop, got {:?}", other),
    }
    assert!(state
        .queue_state
        .lock()
        .await
        .jobs
        .iter()
        .any(|j| j.platform_id == platform_id && j.paused));

    // 4. Failed download reports previous error and retries.
    {
        let mut st = state.queue_state.lock().await;
        if let Some(j) = st.jobs.iter_mut().find(|j| j.platform_id == platform_id) {
            j.last_error = Some("HTTP 503".into());
        }
    }
    match check_core_for_upload_with(
        Arc::clone(&state),
        fqbn,
        None,
        &live,
        || async { Ok(vec![]) },
        || async { false },
    )
    .await
    {
        CoreUploadCheck::Stopped { message, is_error } => {
            assert!(!is_error);
            assert!(message.contains("HTTP 503"));
            assert!(message.contains("Retrying download"));
        }
        other => panic!("expected Retried stop, got {:?}", other),
    }

    if saved_jobs.is_empty() {
        let _ = fs::remove_file(&qpath);
    } else if let Ok(json) = serde_json::to_string_pretty(&saved_jobs) {
        let _ = fs::write(&qpath, json);
    }
}
