mod common;

#[cfg(test)]
mod hil_phase5 {
    use super::common::TempDirGuard;
    use flashcode_lib::engine::lsp::encode_lsp_frame;
    use flashcode_lib::engine::pin_scanner::scan_sketch_pins;
    #[cfg(unix)]
    use flashcode_lib::engine::serial::port_io::configure_termios;
    use flashcode_lib::engine::serial::{PortLockManager, PortLockMeta, SerialDetector};
    use flashcode_lib::engine::toolchain::ToolchainEngine;
    #[cfg(unix)]
    use std::ffi::CString;
    use std::fs;
    use std::time::Instant;

    #[test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Phase 5 100-iteration PinScanner & LSP frame stress"
    )]
    fn hil_p5_01_hundred_edit_pin_scan_and_lsp_endurance() {
        let guard = TempDirGuard::new("fc_hil_p5_lsp");
        let dir = &guard.path;
        let sketch = dir.join(format!(
            "{}.ino",
            dir.file_name().unwrap().to_string_lossy()
        ));

        let pins = [34u16, 6, 12, 4];
        let start = Instant::now();
        for i in 0..100usize {
            let pin = pins[i % pins.len()];
            let src = format!(
                "#define P {pin}\nvoid setup() {{\n  pinMode(P, OUTPUT);\n  Serial.begin(115200);\n}}\nvoid loop() {{\n  digitalWrite(P, {});\n}}\n",
                if i % 2 == 0 { "HIGH" } else { "LOW" }
            );
            fs::write(&sketch, &src).expect("write iteration sketch");
            let report = scan_sketch_pins(dir.to_string_lossy().as_ref(), "esp32:esp32:esp32cam")
                .expect("scan_sketch_pins iteration");
            match pin {
                34 | 6 => assert!(report.conflict_count >= 1),
                12 => assert!(report.warning_count >= 1),
                4 => {
                    assert_eq!(report.conflict_count, 0);
                    assert_eq!(report.warning_count, 0);
                }
                _ => unreachable!(),
            }

            let lsp_payload = serde_json::json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didChange",
                "params": {
                    "textDocument": { "uri": format!("file://{}", sketch.display()), "version": i + 1 },
                    "contentChanges": [{ "text": src }]
                }
            });
            let framed = encode_lsp_frame(&lsp_payload.to_string());
            assert!(framed.starts_with(b"Content-Length: "));
        }
        let elapsed = start.elapsed();
        let avg_ms = elapsed.as_secs_f64() * 1000.0 / 100.0;
        println!(
            "[HIL P5] 100 edit+PinScan+LSP cycles completed in {}ms (avg {:.2}ms/cycle)",
            elapsed.as_millis(),
            avg_ms
        );
        assert!(
            avg_ms < 50.0,
            "PinScanner + LSP framing averaged {avg_ms:.2}ms/cycle (expected < 50ms)"
        );
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical Nano + ESP32-CAM and installed AVR/ESP32 cores"
    )]
    async fn hil_p5_02_dual_board_soak_and_lock_cleanup() {
        let ports = SerialDetector::list_ports();
        assert!(ports.len() >= 2, "Expected >= 2 connected USB boards");
        let nano_port = ports
            .iter()
            .find(|p| p.description.to_ascii_lowercase().contains("1a86"))
            .map(|p| p.port_name.clone())
            .unwrap_or_else(|| ports[0].port_name.clone());

        let guard = TempDirGuard::new("fc_hil_p5_lock");
        let lock_dir = guard.path.join("locks");
        let mgr = PortLockManager::new(lock_dir.clone());

        // Seed a stale dead-PID lockfile and verify reclamation + clean RAII release
        fs::create_dir_all(&lock_dir).expect("create lock dir");
        let stale_path = mgr.lock_path_for(&nano_port);
        let stale_meta = PortLockMeta {
            pid: 999_999_999,
            window_label: Some("crashed_win".to_string()),
            port_name: nano_port.clone(),
            acquired_at_epoch: 1,
        };
        fs::write(&stale_path, serde_json::to_string(&stale_meta).unwrap())
            .expect("write stale lock");

        for cycle in 1..=3 {
            let port_guard = mgr
                .try_acquire_guard(&nano_port, Some("soak_main"))
                .expect("reclaim stale lock and acquire live port lock");

            #[cfg(unix)]
            {
                let c_port = CString::new(nano_port.clone()).unwrap();
                let fd = unsafe { libc::open(c_port.as_ptr(), libc::O_RDWR | libc::O_NOCTTY) };
                assert!(fd >= 0, "open {nano_port} failed on soak cycle {cycle}");
                configure_termios(fd, 115_200).expect("configure 115200 baud");
                unsafe { libc::close(fd) };
            }
            drop(port_guard);
            assert!(
                !stale_path.exists(),
                "PortLockGuard drop must delete lockfile on cycle {cycle}"
            );
        }

        // Verify alternating warm builds across Nano & ESP32-CAM remain healthy under repeat cycles
        let sketch_guard = TempDirGuard::new("fc_hil_p5_builds");
        let dir_name = sketch_guard.path.file_name().unwrap().to_string_lossy();
        let sketch = sketch_guard.path.join(format!("{dir_name}.ino"));
        fs::write(
            &sketch,
            "void setup(){Serial.begin(115200);}\nvoid loop(){delay(50);}\n",
        )
        .expect("write soak sketch");

        let engine = ToolchainEngine::new();
        for fqbn in ["arduino:avr:nano:cpu=atmega328", "esp32:esp32:esp32cam"] {
            let res = engine
                .compile(&sketch, fqbn, None, None, "verify")
                .await
                .expect("soak compile");
            assert!(
                res.success,
                "Soak compile failed for {fqbn}: {}",
                res.stderr
            );
            println!("[HIL P5] Compiled {fqbn} cleanly in {}ms", res.elapsed_ms);
        }
    }

    #[cfg(unix)]
    #[test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Phase 5D.3 clean uninstaller sandbox user data preservation"
    )]
    fn hil_p5_03_uninstaller_sandbox_preserves_user_data() {
        use flashcode_lib::engine::uninstall::reaper::build_unix_uninstall_script;
        use flashcode_lib::engine::uninstall::UninstallManifest;
        use std::process::Command;

        let guard = TempDirGuard::new("fc_hil_p5_uninstall_sandbox");
        let home = &guard.path;

        // Protected user data
        let sketch1 = home.join("Arduino/MyImportantSketch/MyImportantSketch.ino");
        let sketch2 = home.join("Documents/Arduino/UserSketch/UserSketch.ino");
        let core_idx = home.join(".arduino15/package_index.json");
        fs::create_dir_all(sketch1.parent().unwrap()).unwrap();
        fs::create_dir_all(sketch2.parent().unwrap()).unwrap();
        fs::create_dir_all(core_idx.parent().unwrap()).unwrap();
        let sketch1_bytes = b"void setup(){Serial.begin(115200);}\nvoid loop(){}\n";
        let sketch2_bytes = b"// user doc sketch\nvoid setup(){}\nvoid loop(){}\n";
        let core_bytes = br#"{"packages":[{"name":"esp32"}]}"#;
        fs::write(&sketch1, sketch1_bytes).unwrap();
        fs::write(&sketch2, sketch2_bytes).unwrap();
        fs::write(&core_idx, core_bytes).unwrap();

        // App artifacts to be purged
        let cache_dir = home.join(".cache/flashcode");
        let config_dir = home.join(".config/flashcode");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(cache_dir.join("dummy.bin"), b"cache").unwrap();
        fs::write(config_dir.join("governance.json"), b"{}").unwrap();

        let manifest = UninstallManifest {
            install_type: "Sandbox Test".to_string(),
            executable_path: String::new(),
            uninstaller_path: None,
            is_deb_package: false,
            deb_packages: Vec::new(),
            is_dev_build: false,
            target_paths: vec![
                cache_dir.to_string_lossy().to_string(),
                config_dir.to_string_lossy().to_string(),
            ],
            optional_toolchain_paths: vec![home.join(".arduino15").to_string_lossy().to_string()],
            keyring_entries: Vec::new(),
            protected_paths: vec![
                home.join("Arduino").to_string_lossy().to_string(),
                home.join("Documents/Arduino").to_string_lossy().to_string(),
            ],
        };

        // Use a non-existent PID so waitloop exits immediately
        let script = build_unix_uninstall_script(999_999_999, &manifest);
        let script_path = home.join("run_uninstall.sh");
        fs::write(&script_path, script).unwrap();

        let status = Command::new("sh")
            .arg(&script_path)
            .status()
            .expect("execute sandbox uninstall script");
        assert!(status.success(), "uninstall script exited non-zero");

        assert!(!cache_dir.exists(), "cache dir must be purged");
        assert!(!config_dir.exists(), "config dir must be purged");
        assert_eq!(fs::read(&sketch1).unwrap(), sketch1_bytes);
        assert_eq!(fs::read(&sketch2).unwrap(), sketch2_bytes);
        assert_eq!(fs::read(&core_idx).unwrap(), core_bytes);
        println!("[HIL P5] Sandbox uninstall purged app artifacts and preserved 100% of user sketchbooks & .arduino15");
    }
}
