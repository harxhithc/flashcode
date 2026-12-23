use super::cache::{
    compute_boards_fingerprint_in_roots, packages_fingerprint_in_roots,
    parse_listall_boards_from_reader, path_fingerprint, safe_fqbn_filename,
};
use super::data::{BUNDLED_BOARDS, POPULAR_BOARD_FQBNS};
use crate::engine::board_db::{derive_board_architecture, derive_board_family};
use crate::engine::platform::atomic_write_json;
use crate::engine::toolchain::ToolchainEngine;
use sha2::{Digest, Sha256};

#[test]
fn board_family_and_architecture_helpers_match_expected_targets() {
    assert_eq!(
        derive_board_family("esp32:esp32:esp32s3", "ESP32S3 Dev Module"),
        "ESP32"
    );
    assert_eq!(
        derive_board_family("rp2040:rp2040:rpipico", "Raspberry Pi Pico"),
        "RP2040"
    );
    assert_eq!(derive_board_architecture("arduino:avr:uno"), "avr");
    assert_eq!(derive_board_architecture("custom"), "embedded");
}

#[test]
fn parses_board_options_json_with_selected_default() {
    let json = r#"{
      "config_options": [
        {
          "option": "cpu",
          "option_label": "Processor",
          "values": [
            { "value": "atmega328", "value_label": "ATmega328P", "selected": false },
            { "value": "atmega328old", "value_label": "ATmega328P (Old Bootloader)", "selected": true }
          ]
        }
      ]
    }"#;
    let opts = ToolchainEngine::parse_board_options_json(json);
    assert_eq!(opts.len(), 1);
    assert_eq!(opts[0].option, "cpu");
    assert_eq!(opts[0].default_value.as_deref(), Some("atmega328old"));
    assert_eq!(opts[0].values.len(), 2);
}

#[test]
fn bundled_boards_catalog_matches_baseline_count_and_checksum() {
    assert_eq!(BUNDLED_BOARDS.len(), 55);
    let mut fqbns: Vec<&str> = BUNDLED_BOARDS.iter().map(|entry| entry.1).collect();
    fqbns.sort_unstable();
    let digest = format!("{:x}", Sha256::digest(fqbns.join("\n").as_bytes()));
    assert_eq!(
        digest,
        "b6f3350a19e5106c14d6323a57f5cc5e8fb4a58369fbd49c4049995a81b7196b"
    );

    assert_eq!(POPULAR_BOARD_FQBNS.len(), 31);
    let pop_digest = format!(
        "{:x}",
        Sha256::digest(POPULAR_BOARD_FQBNS.join("\n").as_bytes())
    );
    assert_eq!(
        pop_digest,
        "39219b5013beaf3efed5a72fcb04dde25b1006489af58cb625ae1cca29dcdfb6"
    );
}

#[test]
fn board_options_falls_back_to_first_value_when_none_selected() {
    let json = r#"{
      "config_options": [
        {
          "option": "PartitionScheme",
          "option_label": "Partition Scheme",
          "values": [
            { "value": "default", "value_label": "Default 4MB" },
            { "value": "huge_app", "value_label": "Huge APP" }
          ]
        },
        {
          "option": "",
          "values": [ { "value": "ignored" } ]
        }
      ]
    }"#;
    let opts = ToolchainEngine::parse_board_options_json(json);
    assert_eq!(opts.len(), 1);
    assert_eq!(opts[0].default_value.as_deref(), Some("default"));
    assert_eq!(
        safe_fqbn_filename("STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8"),
        "STMicroelectronics_stm32_GenF1_pnum_BLUEPILL_F103C8.json"
    );
}

#[test]
fn atomic_write_json_persists_valid_json_without_tmp_leftover() {
    let dir = std::env::temp_dir().join(format!("fc_board_cache_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let path = dir.join("nested").join("cache.json");
    let payload = serde_json::json!({ "ok": true, "count": 55 });
    atomic_write_json(&path, &payload).unwrap();
    let read_back: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(read_back, payload);
    let leftovers: Vec<_> = std::fs::read_dir(path.parent().unwrap())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "leftover tmp files: {:?}", leftovers);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn boards_and_options_cache_invalidate_on_vendor_hardware_dir_upgrade() {
    let root = std::env::temp_dir().join(format!("fc_board_fp_upgrade_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let packages = root.join("packages");
    let v1 = packages
        .join("esp32")
        .join("hardware")
        .join("esp32")
        .join("3.3.7");
    let v2 = packages
        .join("esp32")
        .join("hardware")
        .join("esp32")
        .join("4.0.0");
    let cli = root.join("arduino-cli");
    let cfg = root.join("arduino-cli.yaml");
    std::fs::create_dir_all(&v1).unwrap();
    std::fs::write(v1.join("platform.txt"), "version=3.3.7\n").unwrap();
    std::fs::write(&cli, b"stub").unwrap();
    std::fs::write(&cfg, b"board_manager:\n").unwrap();

    let top_before = path_fingerprint(&packages);
    let (opts_dirs_before, opts_digest_before) =
        packages_fingerprint_in_roots(std::slice::from_ref(&root));
    let fp_before = compute_boards_fingerprint_in_roots(&cli, std::slice::from_ref(&root), &cfg);

    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::create_dir_all(&v2).unwrap();
    std::fs::write(v2.join("platform.txt"), "version=4.0.0\n").unwrap();

    let top_after = path_fingerprint(&packages);
    let (opts_dirs_after, opts_digest_after) =
        packages_fingerprint_in_roots(std::slice::from_ref(&root));
    let fp_after = compute_boards_fingerprint_in_roots(&cli, std::slice::from_ref(&root), &cfg);

    // Top-level packages/ metadata stays unchanged during an in-place vendor core upgrade,
    // while recursive hardware_digest invalidates both boards and board_options fingerprints.
    assert_eq!(top_before, top_after);
    assert_eq!(opts_dirs_before, opts_dirs_after);
    assert_ne!(opts_digest_before, opts_digest_after);
    assert_ne!(fp_before, fp_after);
    let json = serde_json::to_value(&fp_after).unwrap();
    assert!(json.get("cli").is_some());
    assert!(json.get("packages_dirs").is_some());
    assert!(json.get("hardware_digest").is_some());
    assert!(json.get("managed_config").is_some());
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn get_default_boards_returns_bundled_immediately_on_cold_miss() {
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, RwLock};
    use std::time::{Duration, Instant};

    static TEST_CACHE: RwLock<Option<super::cache::BoardsDiskCache>> = RwLock::new(None);
    static TEST_BG_ACTIVE: AtomicBool = AtomicBool::new(false);

    let root = std::env::temp_dir().join(format!("fc_boards_nb_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let fake_cli = root.join("arduino-cli");
    std::fs::write(&fake_cli, b"stub").unwrap();
    let cache_path = root.join("boards_v1.json");

    let state = Arc::new(ToolchainRuntimeState::new());
    state.mark_config_ready();
    let (tx, rx) = tokio::sync::oneshot::channel();

    let t0 = Instant::now();
    let initial = ToolchainEngine::get_default_boards_nonblocking_with(
        state,
        fake_cli,
        cache_path.clone(),
        &TEST_CACHE,
        &TEST_BG_ACTIVE,
        |_cli| async move {
            tokio::time::sleep(Duration::from_millis(80)).await;
            parse_listall_boards_from_reader(
                br#"{"boards":[{"name":"Custom Test Board","fqbn":"custom:arch:testboard","extra_blob":{"ignored":[1,2,3]},"platform":{"release":{"name":"Custom"},"metadata":{"id":"custom:arch"}}}]}"#
                    .as_slice(),
            )
        },
        move |boards| {
            let _ = tx.send(boards);
        },
    )
    .await;

    assert!(t0.elapsed() < Duration::from_millis(50));
    assert_eq!(initial.len(), 55);

    let updated = tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .expect("background board refresh should emit")
        .expect("sender should not drop");
    assert!(updated.iter().any(|b| b.fqbn == "custom:arch:testboard"));
    assert!(updated.len() > 55);
    assert!(cache_path.is_file());
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn get_default_boards_waits_for_config_ready_before_running_listall() {
    use crate::engine::toolchain::state::ToolchainRuntimeState;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, RwLock};
    use std::time::Duration;

    static TEST_CACHE: RwLock<Option<super::cache::BoardsDiskCache>> = RwLock::new(None);
    static TEST_BG_ACTIVE: AtomicBool = AtomicBool::new(false);

    let root = std::env::temp_dir().join(format!("fc_boards_gate_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let fake_cli = root.join("arduino-cli");
    std::fs::write(&fake_cli, b"stub").unwrap();
    let cache_path = root.join("boards_v1.json");

    let state = Arc::new(ToolchainRuntimeState::new());
    let fetcher_ran = Arc::new(AtomicBool::new(false));
    let ran_clone = Arc::clone(&fetcher_ran);
    let (tx, rx) = tokio::sync::oneshot::channel();

    let initial = ToolchainEngine::get_default_boards_nonblocking_with(
        Arc::clone(&state),
        fake_cli,
        cache_path,
        &TEST_CACHE,
        &TEST_BG_ACTIVE,
        move |_cli| async move {
            ran_clone.store(true, Ordering::SeqCst);
            parse_listall_boards_from_reader(br#"{"boards":[]}"#.as_slice())
        },
        move |boards| {
            let _ = tx.send(boards);
        },
    )
    .await;

    assert_eq!(initial.len(), 55);
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert!(!fetcher_ran.load(Ordering::SeqCst));

    state.mark_config_ready();
    let updated = tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .expect("refresh should finish after config_ready")
        .expect("sender should not drop");
    assert!(fetcher_ran.load(Ordering::SeqCst));
    assert_eq!(updated.len(), 55);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn streaming_listall_parser_ignores_unknown_fields_and_null_boards() {
    let raw = br#"{
      "boards": [
        { "name": "Ignored Empty", "fqbn": "" },
        {
          "name": "Sample Board",
          "fqbn": "vendor:arch:sample",
          "config_options": [{ "huge": "ignored" }],
          "platform": {
            "release": { "name": "Vendor Core", "resources": [1, 2, 3] },
            "metadata": { "id": "vendor:arch" }
          }
        }
      ]
    }"#;
    let parsed = parse_listall_boards_from_reader(raw.as_slice()).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].fqbn, "vendor:arch:sample");
    assert_eq!(parsed[0].platform_name.as_deref(), Some("Vendor Core"));
    assert_eq!(parsed[0].platform_id.as_deref(), Some("vendor:arch"));

    let null_boards = parse_listall_boards_from_reader(br#"{"boards":null}"#.as_slice()).unwrap();
    assert!(null_boards.is_empty());
}
