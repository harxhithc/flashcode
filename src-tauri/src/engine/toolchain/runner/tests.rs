use crate::engine::toolchain::ToolchainEngine;
use std::path::Path;

#[test]
fn sanitize_stale_sketch_profile_removes_mismatched_yaml_only() {
    let dir = std::env::temp_dir().join(format!("fc_runner_prof_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let yaml = dir.join("sketch.yaml");
    std::fs::write(
        &yaml,
        "default_profile: uno\nprofiles:\n  uno:\n    fqbn: arduino:avr:uno\n",
    )
    .unwrap();

    assert!(!ToolchainEngine::sanitize_stale_sketch_profile(
        &dir,
        "arduino:avr:uno"
    ));
    assert!(yaml.is_file());

    assert!(ToolchainEngine::sanitize_stale_sketch_profile(
        &dir,
        "esp32:esp32:esp32"
    ));
    assert!(!yaml.is_file());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn find_firmware_bin_prefers_ino_bin() {
    let dir = std::env::temp_dir().join(format!("fc_runner_bin_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    assert!(ToolchainEngine::find_firmware_bin(&dir).is_none());
    std::fs::write(dir.join("partitions.bin"), b"part").unwrap();
    assert!(ToolchainEngine::find_firmware_bin(&dir).is_none());
    std::fs::write(dir.join("firmware.bin"), b"fallback").unwrap();
    assert_eq!(
        ToolchainEngine::find_firmware_bin(&dir)
            .unwrap()
            .file_name()
            .unwrap(),
        "firmware.bin"
    );
    std::fs::write(dir.join("app.ino.bin"), b"fw").unwrap();
    assert_eq!(
        ToolchainEngine::find_firmware_bin(&dir)
            .unwrap()
            .file_name()
            .unwrap(),
        "app.ino.bin"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upload_diagnostic_matcher_covers_nano_ota_and_esp32_hints() {
    let nano = ToolchainEngine::match_upload_diagnostic(
        "arduino:avr:nano",
        false,
        "/dev/ttyUSB0",
        "",
        "avrdude: stk500_getsync() attempt 1 of 10: not in sync",
    )
    .unwrap();
    assert!(nano.contains("Old Bootloader"));

    let ota = ToolchainEngine::match_upload_diagnostic(
        "esp32:esp32:esp32",
        true,
        "ota://192.168.1.50",
        "",
        "ERROR: No response from device",
    )
    .unwrap();
    assert!(ota.contains("Minimal SPIFFS"));

    let esp = ToolchainEngine::match_upload_diagnostic(
        "esp32:esp32:esp32",
        false,
        "/dev/ttyUSB0",
        "",
        "A fatal error occurred: Failed to connect to ESP32: Timed out waiting for packet header",
    )
    .unwrap();
    assert!(esp.contains("BOOT/IO0"));
}

#[test]
fn compile_args_include_ccache_properties_per_architecture() {
    let sketch = Path::new("/tmp/sketch");
    let build = Path::new("/tmp/build");
    let ccache = Path::new("/tmp/ccache-bin");

    let avr =
        ToolchainEngine::build_compile_args("arduino:avr:uno", sketch, build, 8, Some(ccache));
    assert_eq!(
        avr,
        vec![
            "compile",
            "--fqbn",
            "arduino:avr:uno",
            "/tmp/sketch",
            "--build-path",
            "/tmp/build",
            "--no-color",
            "--jobs",
            "8",
            "--build-property",
            &format!("compiler.path=/tmp/ccache-bin{}", std::path::MAIN_SEPARATOR),
            "--build-property",
            "compiler.c.elf.cmd=avr-gcc-real",
        ]
    );

    let esp =
        ToolchainEngine::build_compile_args("esp32:esp32:esp32", sketch, build, 4, Some(ccache));
    assert!(esp.contains(&"compiler.c.elf.cmd={compiler.prefix}g++-real".to_string()));

    let other = ToolchainEngine::build_compile_args(
        "rp2040:rp2040:rpipico",
        sketch,
        build,
        2,
        Some(ccache),
    );
    assert!(other.contains(&"compiler.c.elf.cmd={compiler.c.elf.cmd}-real".to_string()));

    let plain = ToolchainEngine::build_compile_args("arduino:avr:uno", sketch, build, 4, None);
    assert!(!plain.iter().any(|arg| arg == "--build-property"));
}

#[test]
fn serial_upload_args_handle_explicit_and_auto_speed() {
    let sketch = Path::new("/tmp/sketch");
    let build = Path::new("/tmp/build");

    let with_speed = ToolchainEngine::build_serial_upload_args(
        "/dev/ttyUSB0",
        "esp32:esp32:esp32",
        sketch,
        build,
        Some("115200"),
    );
    assert_eq!(
        with_speed,
        vec![
            "upload",
            "-v",
            "-p",
            "/dev/ttyUSB0",
            "--fqbn",
            "esp32:esp32:esp32",
            "/tmp/sketch",
            "--build-path",
            "/tmp/build",
            "--no-color",
            "--upload-property",
            "upload.speed=115200",
        ]
    );

    let auto = ToolchainEngine::build_serial_upload_args(
        "/dev/ttyUSB0",
        "esp32:esp32:esp32",
        sketch,
        build,
        Some("auto"),
    );
    assert!(!auto.iter().any(|arg| arg == "--upload-property"));
}

#[test]
fn redact_secrets_replaces_non_empty_secrets() {
    use std::borrow::Cow;
    let unchanged = ToolchainEngine::redact_secrets("clean output", &["hunter2", ""]);
    assert!(matches!(unchanged, Cow::Borrowed("clean output")));
    assert_eq!(
        ToolchainEngine::redact_secrets("pw=hunter2 user=ok", &["hunter2", ""]),
        "pw=*** user=ok"
    );
}

#[cfg(unix)]
#[test]
fn populate_ccache_symlinks_wraps_compilers_and_links_tools() {
    use std::collections::HashSet;
    let root = std::env::temp_dir().join(format!("fc_ccache_sym_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let src_bin = root.join("src_bin");
    let dst_bin = root.join("ccache_bin");
    let fake_ccache = root.join("ccache");
    std::fs::create_dir_all(&src_bin).unwrap();
    std::fs::write(&fake_ccache, b"ccache").unwrap();
    std::fs::write(src_bin.join("avr-gcc"), b"gcc").unwrap();
    std::fs::write(src_bin.join("avr-ar"), b"ar").unwrap();

    let mut dirs = HashSet::new();
    dirs.insert(src_bin.clone());
    assert!(
        ToolchainEngine::populate_ccache_symlinks_from_dirs(&fake_ccache, &dst_bin, &dirs)
            .is_some()
    );

    assert_eq!(
        std::fs::read_link(dst_bin.join("avr-gcc")).unwrap(),
        fake_ccache
    );
    assert_eq!(
        std::fs::read_link(dst_bin.join("avr-gcc-real")).unwrap(),
        src_bin.join("avr-gcc")
    );
    assert_eq!(
        std::fs::read_link(dst_bin.join("avr-ar")).unwrap(),
        src_bin.join("avr-ar")
    );
    assert!(!dst_bin.join("avr-ar-real").exists());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn build_result_json_contract_matches_baseline_fields() {
    let result = crate::engine::toolchain::BuildResult {
        success: true,
        elapsed_ms: 1235,
        stdout: "ok".into(),
        stderr: String::new(),
        ccache_used: true,
        cached_build: false,
    };
    let json = serde_json::to_value(&result).unwrap();
    let obj = json.as_object().unwrap();
    assert_eq!(obj.len(), 6);
    assert_eq!(obj.get("success").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(obj.get("elapsed_ms").and_then(|v| v.as_u64()), Some(1235));
    assert_eq!(obj.get("stdout").and_then(|v| v.as_str()), Some("ok"));
    assert_eq!(obj.get("stderr").and_then(|v| v.as_str()), Some(""));
    assert_eq!(obj.get("ccache_used").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(
        obj.get("cached_build").and_then(|v| v.as_bool()),
        Some(false)
    );
}

#[cfg(unix)]
#[test]
fn populate_ccache_symlinks_replaces_existing_symlink_on_rerun_baseline() {
    use std::collections::HashSet;
    let root = std::env::temp_dir().join(format!("fc_ccache_rerun_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let src_bin = root.join("src_bin");
    let dst_bin = root.join("ccache_bin");
    let fake_ccache = root.join("ccache");
    std::fs::create_dir_all(&src_bin).unwrap();
    std::fs::write(&fake_ccache, b"ccache").unwrap();
    std::fs::write(src_bin.join("avr-gcc"), b"gcc").unwrap();

    let mut dirs = HashSet::new();
    dirs.insert(src_bin);
    assert!(
        ToolchainEngine::populate_ccache_symlinks_from_dirs(&fake_ccache, &dst_bin, &dirs)
            .is_some()
    );
    assert!(
        ToolchainEngine::populate_ccache_symlinks_from_dirs(&fake_ccache, &dst_bin, &dirs)
            .is_some()
    );
    assert_eq!(
        std::fs::read_link(dst_bin.join("avr-gcc")).unwrap(),
        fake_ccache
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn ccache_sync_skips_relinking_when_fingerprint_unchanged() {
    let root = std::env::temp_dir().join(format!("fc_ccache_manifest_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data_root = root.join("data");
    let src_bin = data_root
        .join("packages")
        .join("arduino")
        .join("tools")
        .join("avr-gcc")
        .join("1.0")
        .join("bin");
    let dst_bin = root.join("ccache_bin");
    let fake_ccache = root.join("ccache");
    std::fs::create_dir_all(&src_bin).unwrap();
    std::fs::write(&fake_ccache, b"ccache").unwrap();
    std::fs::write(src_bin.join("avr-gcc"), b"gcc").unwrap();

    let first = ToolchainEngine::ensure_ccache_symlinks_with_roots(
        &fake_ccache,
        &dst_bin,
        std::slice::from_ref(&data_root),
    )
    .unwrap();
    assert_eq!(first, vec![src_bin.clone()]);
    let wrapper = dst_bin.join("avr-gcc");
    let link_meta_1 = std::fs::symlink_metadata(&wrapper).unwrap();
    let mtime_1 = link_meta_1.modified().unwrap();

    std::thread::sleep(std::time::Duration::from_millis(25));
    let second = ToolchainEngine::ensure_ccache_symlinks_with_roots(
        &fake_ccache,
        &dst_bin,
        std::slice::from_ref(&data_root),
    )
    .unwrap();
    assert_eq!(second, first);
    assert_eq!(
        std::fs::symlink_metadata(&wrapper)
            .unwrap()
            .modified()
            .unwrap(),
        mtime_1
    );

    // Deleting the sentinel wrapper forces recreation on the next sync.
    std::fs::remove_file(&wrapper).unwrap();
    assert!(ToolchainEngine::ensure_ccache_symlinks_with_roots(
        &fake_ccache,
        &dst_bin,
        std::slice::from_ref(&data_root),
    )
    .is_some());
    assert!(wrapper.exists());

    // Adding a new compiler binary invalidates the tools digest and updates wrappers.
    std::fs::write(src_bin.join("avr-g++"), b"g++").unwrap();
    assert!(ToolchainEngine::ensure_ccache_symlinks_with_roots(
        &fake_ccache,
        &dst_bin,
        std::slice::from_ref(&data_root),
    )
    .is_some());
    assert!(dst_bin.join("avr-g++").exists());

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn run_streaming_cancels_immediately_via_notify() {
    use crate::engine::process::{run_streaming, ProcessCancel, ProcessSpec};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use tokio::sync::Notify;

    let flag = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    let flag_tx = Arc::clone(&flag);
    let notify_tx = Arc::clone(&notify);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        flag_tx.store(true, Ordering::SeqCst);
        notify_tx.notify_waiters();
    });

    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "sleep 5"])
        .timeout(Duration::from_secs(5));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "ping -n 6 127.0.0.1 >nul"])
        .timeout(Duration::from_secs(5));

    let t0 = Instant::now();
    let res = run_streaming(
        spec,
        ProcessCancel::from_flag(flag).with_notify(notify),
        |_, _| {},
    )
    .await;
    assert!(res.is_err());
    let max_wait = if cfg!(windows) {
        Duration::from_millis(1000)
    } else {
        Duration::from_millis(120)
    };
    assert!(
        t0.elapsed() < max_wait,
        "expected Notify cancel <{:?}, got {:?}",
        max_wait,
        t0.elapsed()
    );
}

#[test]
fn line_batcher_preserves_order_respects_max_lines_bytes_and_flushes_on_end() {
    use super::process_io::LineBatcher;
    use crate::engine::process::StreamSource;
    use crate::engine::toolchain::UploadProgressEntry;

    let mut emitted: Vec<Vec<UploadProgressEntry>> = Vec::new();
    let mut batcher = LineBatcher::new(3, 10);

    batcher.push_sanitized(StreamSource::Stdout, "aa", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    batcher.push_sanitized(StreamSource::Stderr, "   ", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    batcher.push_sanitized(StreamSource::Stderr, "bb", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    batcher.push_sanitized(StreamSource::Stdout, "cc", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0].len(), 3);
    assert_eq!(emitted[0][0].msg_type, "stdout");
    assert_eq!(emitted[0][0].message, "aa");
    assert_eq!(emitted[0][1].msg_type, "stderr");
    assert_eq!(emitted[0][1].message, "bb");
    assert_eq!(emitted[0][2].msg_type, "stdout");
    assert_eq!(emitted[0][2].message, "cc");

    batcher.push_sanitized(StreamSource::Stdout, "123456", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    assert_eq!(emitted.len(), 1);
    // Next line pushes total to 12 > 10, so "123456" flushes first.
    batcher.push_sanitized(StreamSource::Stderr, "abcdef", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    assert_eq!(emitted.len(), 2);
    assert_eq!(emitted[1][0].message, "123456");

    // Single oversized line flushes immediately as a 1-entry batch.
    batcher.push_sanitized(StreamSource::Stdout, "0123456789xy", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    assert_eq!(emitted.len(), 4);
    assert_eq!(emitted[2][0].message, "abcdef");
    assert_eq!(emitted[3][0].message, "0123456789xy");

    batcher.push_sanitized(StreamSource::Stdout, "tail", &[], &[], |e| {
        emitted.push(e.to_vec())
    });
    assert_eq!(emitted.len(), 4);
    batcher.flush(|e| emitted.push(e.to_vec()));
    assert_eq!(emitted.len(), 5);
    assert_eq!(emitted[4][0].message, "tail");
    // Flushing an empty batcher is a no-op.
    batcher.flush(|e| emitted.push(e.to_vec()));
    assert_eq!(emitted.len(), 5);
}

#[test]
fn line_batcher_redacts_secrets_and_remaps_paths_before_batching() {
    use super::process_io::LineBatcher;
    use crate::engine::process::StreamSource;
    use crate::engine::toolchain::UploadProgressEntry;

    let mut emitted: Vec<Vec<UploadProgressEntry>> = Vec::new();
    let mut batcher = LineBatcher::new(64, 16 * 1024);
    let remaps = vec![("/staging/win".to_string(), "/user/sketch".to_string())];
    let mut emit = |entries: &[UploadProgressEntry]| emitted.push(entries.to_vec());

    batcher.push_sanitized(
        StreamSource::Stderr,
        "pw=s3cr3t path=/staging/win/main.ino",
        &["s3cr3t"],
        &remaps,
        &mut emit,
    );
    batcher.flush(&mut emit);

    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0].len(), 1);
    assert_eq!(emitted[0][0].msg_type, "stderr");
    assert_eq!(emitted[0][0].message, "pw=*** path=/user/sketch/main.ino");
    assert!(!emitted[0][0].message.contains("s3cr3t"));
}

#[test]
fn compile_and_upload_resolve_identical_build_dir_for_staged_saved_sketch() {
    let root = std::env::temp_dir().join(format!("fc_runner_bdir_par_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let sketch_a = root.join("SketchA");
    let sketch_b = root.join("SketchB");
    std::fs::create_dir_all(&sketch_a).unwrap();
    std::fs::create_dir_all(&sketch_b).unwrap();
    let ino_a = sketch_a.join("SketchA.ino");
    let ino_b = sketch_b.join("SketchB.ino");
    std::fs::write(&ino_a, "void setup(){} void loop(){}").unwrap();
    std::fs::write(&ino_b, "void setup(){} void loop(){}").unwrap();

    let staging_a = ToolchainEngine::get_staging_dir(&ToolchainEngine::staging_id_for_sketch(
        Some(&ino_a),
        Some("main"),
    ));
    let staging_b = ToolchainEngine::get_staging_dir(&ToolchainEngine::staging_id_for_sketch(
        Some(&ino_b),
        Some("main"),
    ));
    assert_ne!(staging_a, staging_b);

    let fqbn = "arduino:avr:uno";
    let logical_a = crate::engine::toolchain::canonical_sketch_root(&ino_a);
    let logical_b = crate::engine::toolchain::canonical_sketch_root(&ino_b);
    let compile_bdir_a = ToolchainEngine::get_build_dir(&logical_a, fqbn);
    let compile_bdir_b = ToolchainEngine::get_build_dir(&logical_b, fqbn);
    let upload_bdir_a = ToolchainEngine::get_build_dir(&ino_a, fqbn);
    let cc_bdir_a = ToolchainEngine::get_build_dir(&sketch_a, fqbn);
    assert_eq!(compile_bdir_a, upload_bdir_a);
    assert_eq!(compile_bdir_a, cc_bdir_a);
    assert_ne!(compile_bdir_a, compile_bdir_b);

    let _ = std::fs::remove_dir_all(&staging_a);
    let _ = std::fs::remove_dir_all(&staging_b);
    let _ = std::fs::remove_dir_all(&compile_bdir_a);
    let _ = std::fs::remove_dir_all(&compile_bdir_b);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn parse_ccache_stats_extracts_counts_and_computes_delta() {
    use super::ccache::{parse_ccache_stats, CcacheStats};
    let before_txt = "\
Cacheable calls:            115 / 190 (60.53%)
  Hits:                       0 / 115 ( 0.00%)
    Direct:                   0
    Preprocessed:             0
  Misses:                   115 / 115 (100.0%)
Uncacheable calls:           75 / 190 (39.47%)
  Called for preprocessing:  75 /  75 (100.0%)
Successful lookups:
  Direct:                     999 / 999 (100.0%)
  Preprocessed:               888 / 888 (100.0%)
Local storage:
  Hits:                     777 / 777
  Misses:                   666 / 666
";
    let after_txt = "\
Cacheable calls:            230 / 380 (60.53%)
  Hits:                     115 / 230 (50.00%)
    Direct:                 112 / 115 (97.39%)
    Preprocessed:             3 / 115 ( 2.61%)
  Misses:                   115 / 230 (50.00%)
Uncacheable calls:          150 / 380 (39.47%)
Local storage:
  Hits:                     115 / 230
  Misses:                   115 / 230
";
    let before = parse_ccache_stats(before_txt).unwrap();
    let after = parse_ccache_stats(after_txt).unwrap();
    assert_eq!(
        before,
        CcacheStats {
            hits_direct: 0,
            hits_preprocessed: 0,
            misses: 115,
            uncacheable: 75,
        }
    );
    let delta = CcacheStats::delta(before, after);
    assert_eq!(delta.hits_direct, 112);
    assert_eq!(delta.hits_preprocessed, 3);
    assert_eq!(delta.total_hits(), 115);
    assert_eq!(delta.misses, 0);
    assert_eq!(delta.uncacheable, 75);
    assert!(parse_ccache_stats("unrelated output").is_none());
}

#[tokio::test]
async fn upload_with_cancel_returns_immediately_when_pre_cancelled() {
    use crate::engine::process::ProcessCancel;
    use crate::engine::toolchain::runner::UploadRequest;
    use std::path::PathBuf;
    use std::sync::{atomic::AtomicBool, Arc};
    let engine = ToolchainEngine {
        arduino_cli_path: PathBuf::from("/nonexistent-cli"),
        ccache_path: None,
        ccache_dir: PathBuf::from("/tmp/fc_unused_cc"),
        ccache_bin_dir: PathBuf::from("/tmp/fc_unused_cc_bin"),
    };
    let req = UploadRequest {
        sketch_path: Path::new("/nonexistent-sketch"),
        fqbn: "esp32:esp32:esp32cam",
        port: "/dev/ttyUSB0",
        upload_speed: None,
        ota_password: None,
        app: None,
        window_label: Some("main"),
    };
    let cancel = ProcessCancel::from_flag(Arc::new(AtomicBool::new(true)));
    let err = engine.upload_with_cancel(req, cancel).await.unwrap_err();
    assert!(err.to_lowercase().contains("cancelled"));
}
