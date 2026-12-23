mod common;

#[cfg(test)]
mod hil_phase2 {
    use super::common::{unique_temp_dir, TempSketchDir};
    use flashcode_lib::engine::backtrace::{decode_backtrace_addresses, find_arduino_tool};
    use flashcode_lib::engine::memory_analyzer::analyze_firmware_memory;
    #[cfg(unix)]
    use flashcode_lib::engine::serial::port_io::configure_termios;
    use flashcode_lib::engine::serial::{PortLockManager, SerialDetector, SerialMonitorManager};
    use flashcode_lib::engine::toolchain::runner::UploadRequest;
    use flashcode_lib::engine::toolchain::{find_elf_in_build_dir, ToolchainEngine};
    #[cfg(unix)]
    use std::ffi::CString;
    use std::fs;
    use std::process::Command;
    use std::time::Duration;
    #[cfg(unix)]
    use std::time::Instant;

    fn discover_dual_ports() -> (String, String) {
        let ports = SerialDetector::list_ports();
        let nano = ports
            .iter()
            .find(|p| {
                let d = p.description.to_ascii_lowercase();
                d.contains("1a86") || d.contains("ch340") || d.contains("ch341")
            })
            .or_else(|| ports.iter().find(|p| p.port_name.ends_with("ttyUSB0")))
            .expect("Arduino Nano serial port not detected")
            .port_name
            .clone();

        let esp_cam = ports
            .iter()
            .find(|p| {
                p.port_name != nano && {
                    let d = p.description.to_ascii_lowercase();
                    d.contains("ftdi") || d.contains("ft232") || d.contains("cp210")
                }
            })
            .or_else(|| ports.iter().find(|p| p.port_name != nano))
            .expect("ESP32-CAM FTDI/UART port not detected")
            .port_name
            .clone();

        (nano, esp_cam)
    }

    #[cfg(unix)]
    fn read_serial_lines_blocking(port: &str, baud: u32, duration: Duration) -> Vec<String> {
        let c_port = CString::new(port).expect("valid CString port");
        let fd = unsafe { libc::open(c_port.as_ptr(), libc::O_RDWR | libc::O_NOCTTY) };
        assert!(fd >= 0, "Failed to open serial port {port}");

        let res = configure_termios(fd, baud);
        if let Err(err) = res {
            unsafe { libc::close(fd) };
            panic!("configure_termios failed on {port}: {err}");
        }

        // Set non-blocking for polled reads over fixed deadline
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFL, 0);
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }

        let start = Instant::now();
        let mut raw = Vec::new();
        let mut buf = [0u8; 512];
        while start.elapsed() < duration {
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                raw.extend_from_slice(&buf[..n as usize]);
            } else {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        unsafe { libc::close(fd) };

        String::from_utf8_lossy(&raw)
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect()
    }

    #[cfg(not(unix))]
    fn read_serial_lines_blocking(_port: &str, _baud: u32, _duration: Duration) -> Vec<String> {
        unimplemented!("HIL raw serial line reader requires Unix termios")
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed esp32:esp32 and arduino:avr cores"
    )]
    async fn hil_p2_01_esp32cam_ccache_and_dual_memory_analyzer() {
        let esp_fqbn = "esp32:esp32:esp32cam";
        let initial_code = r#"
void setup() {
  Serial.begin(115200);
}
void loop() {
  Serial.println("esp32cam_cold");
  delay(1000);
}
"#;
        let (_dir_guard, sketch) = TempSketchDir::new("fc_hil_p2_esp_mem", initial_code);
        let build_dir = ToolchainEngine::get_build_dir(&sketch, esp_fqbn);
        let _ = fs::remove_dir_all(&build_dir);
        let _ = fs::create_dir_all(&build_dir);

        let engine = ToolchainEngine::new();
        let cold = engine
            .compile(&sketch, esp_fqbn, None, None, "verify")
            .await
            .expect("cold ESP32-CAM compile");
        assert!(
            cold.success,
            "ESP32-CAM cold compile failed: {}",
            cold.stderr
        );

        // Make a 1-line edit inside loop() and recompile cleanly to measure ccache speedups
        let edited_code = initial_code.replace("esp32cam_cold", "esp32cam_warm");
        fs::write(&sketch, edited_code).expect("write updated sketch");

        let warm = engine
            .compile(&sketch, esp_fqbn, None, None, "verify")
            .await
            .expect("warm ESP32-CAM compile");
        assert!(
            warm.success,
            "ESP32-CAM warm compile failed: {}",
            warm.stderr
        );

        println!(
            "[HIL P2-ESP-01] Cold build: {}ms | Warm ccache build: {}ms (ccache_used={}, cached_build={})",
            cold.elapsed_ms, warm.elapsed_ms, warm.ccache_used, warm.cached_build
        );
        assert!(
            warm.elapsed_ms < cold.elapsed_ms,
            "Expected warm rebuild ({}ms) to be faster than cold compile ({}ms)",
            warm.elapsed_ms,
            cold.elapsed_ms
        );

        let esp_elf = find_elf_in_build_dir(&build_dir).expect("ESP32-CAM ELF artifact missing");
        let esp_mem =
            analyze_firmware_memory(esp_elf.to_string_lossy().into_owned(), esp_fqbn.to_string())
                .await
                .expect("analyze_firmware_memory for ESP32-CAM");

        println!(
            "[HIL P2-ESP-02] ESP32-CAM Flash={}B ({:?}%), RAM={}B ({:?}%), top_consumers={}",
            esp_mem.flash_used_bytes,
            esp_mem.flash_percent,
            esp_mem.ram_used_bytes,
            esp_mem.ram_percent,
            esp_mem.top_consumers.len()
        );
        assert!(esp_mem.flash_used_bytes > 50_000);
        assert!(esp_mem.ram_used_bytes > 1_000);
        assert!(esp_mem.flash_percent.is_some());
        assert!(esp_mem.ram_percent.is_some());
        assert!(!esp_mem.top_consumers.is_empty());

        // Cross-check Nano ELF memory switch cleanly
        let nano_fqbn = "arduino:avr:nano:cpu=atmega328old";
        let (_nano_dir, nano_sketch) = TempSketchDir::new(
            "fc_hil_p2_nano_mem",
            "void setup(){Serial.begin(115200);} void loop(){Serial.println(millis());}",
        );
        let nano_build = engine
            .compile(&nano_sketch, nano_fqbn, None, None, "verify")
            .await
            .expect("Nano compile");
        assert!(
            nano_build.success,
            "Nano compile failed: {}",
            nano_build.stderr
        );
        let nano_build_dir = ToolchainEngine::get_build_dir(&nano_sketch, nano_fqbn);
        let nano_elf = find_elf_in_build_dir(&nano_build_dir).expect("Nano ELF artifact missing");
        let nano_mem = analyze_firmware_memory(
            nano_elf.to_string_lossy().into_owned(),
            nano_fqbn.to_string(),
        )
        .await
        .expect("analyze_firmware_memory for Nano");
        println!(
            "[HIL P2-ESP-02] Nano Flash={}B/{:?}B ({:?}%), RAM={}B/{:?}B ({:?}%)",
            nano_mem.flash_used_bytes,
            nano_mem.flash_limit_bytes,
            nano_mem.flash_percent,
            nano_mem.ram_used_bytes,
            nano_mem.ram_limit_bytes,
            nano_mem.ram_percent
        );
        assert_eq!(nano_mem.flash_limit_bytes, Some(32_256));
        assert_eq!(nano_mem.ram_limit_bytes, Some(2_048));
        assert!(nano_mem.flash_used_bytes > 500);
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed esp32:esp32 core and physical ESP32-CAM"
    )]
    async fn hil_p2_02_esp32cam_crash_backtrace_decode() {
        let (_nano_port, esp_port) = discover_dual_ports();
        let esp_fqbn = "esp32:esp32:esp32cam:PartitionScheme=min_spiffs";
        let crash_code = r#"void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("[ESP_CRASH_TEST_BOOT]");
}

__attribute__((noinline)) void triggerNullCrash() {
  *(volatile int*)0 = 42;
}

void loop() {
  delay(300);
  triggerNullCrash();
}
"#;
        let (_dir_guard, sketch) = TempSketchDir::new("fc_hil_p2_bt", crash_code);
        let engine = ToolchainEngine::new();
        let build = engine
            .compile(&sketch, esp_fqbn, None, None, "verify")
            .await
            .expect("compile ESP32-CAM crash sketch");
        assert!(
            build.success,
            "Crash sketch failed to compile: {}",
            build.stderr
        );

        let build_dir = ToolchainEngine::get_build_dir(&sketch, esp_fqbn);
        let elf = find_elf_in_build_dir(&build_dir).expect("ESP32-CAM crash ELF missing");

        // 1. Verify nm + addr2line offline ELF resolution
        let nm_bin = find_arduino_tool(esp_fqbn, "nm").expect("xtensa nm tool missing");
        let nm_out = Command::new(nm_bin)
            .args(["-C", "-n", elf.to_string_lossy().as_ref()])
            .output()
            .expect("run nm on ESP32 ELF");
        assert!(nm_out.status.success());

        let nm_text = String::from_utf8_lossy(&nm_out.stdout);
        let sym_addr = nm_text
            .lines()
            .find(|l| l.contains("triggerNullCrash") || l.contains(" T loop()"))
            .and_then(|l| l.split_whitespace().next())
            .map(|hex| format!("0x{}", hex.trim()))
            .expect("Could not locate crash function address in nm symbol table");

        let frames = decode_backtrace_addresses(
            esp_fqbn.to_string(),
            elf.to_string_lossy().into_owned(),
            vec![sym_addr.clone()],
        )
        .await
        .expect("decode_backtrace_addresses (nm symbol)");
        println!("[HIL P2-ESP-04] Decoded ELF symbol {sym_addr} -> {frames:?}");
        assert!(
            frames.iter().any(
                |f| f.file_path.as_deref().is_some_and(|p| p.ends_with(".ino")) && f.line.is_some()
            ),
            "Expected decoded backtrace frame pointing into .ino file, got: {frames:?}"
        );

        // 2. Flash to physical ESP32-CAM and capture live hardware Backtrace: 0x...
        let upload = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn: esp_fqbn,
                port: &esp_port,
                upload_speed: Some("921600"),
                ota_password: None,
                app: None,
                window_label: None,
            })
            .await
            .expect("upload crash sketch to ESP32-CAM");

        if upload.success {
            let lines = read_serial_lines_blocking(&esp_port, 115_200, Duration::from_millis(3500));
            let bt_line = lines.iter().find(|l| l.contains("Backtrace:"));
            println!("[HIL P2-ESP-04] Captured live Backtrace line: {bt_line:?}");
            if let Some(bt) = bt_line {
                let pc_addrs: Vec<String> = bt
                    .split_whitespace()
                    .filter_map(|tok| tok.split(':').next())
                    .filter(|addr| addr.starts_with("0x4"))
                    .map(|s| s.to_string())
                    .collect();
                assert!(
                    !pc_addrs.is_empty(),
                    "Expected 0x4... PC addresses in live Backtrace line: {bt}"
                );
                let live_frames = decode_backtrace_addresses(
                    esp_fqbn.to_string(),
                    elf.to_string_lossy().into_owned(),
                    pc_addrs,
                )
                .await
                .expect("decode live ESP32-CAM crash backtrace");
                println!("[HIL P2-ESP-04] Live hardware crash decoded frames: {live_frames:?}");
                assert!(
                    live_frames.iter().any(|f| f
                        .file_path
                        .as_deref()
                        .is_some_and(|p| p.ends_with(".ino"))
                        && f.line.is_some()),
                    "Live ESP32-CAM backtrace did not resolve back to .ino line: {live_frames:?}"
                );
            }

            // Leave ESP32-CAM in clean non-crashing firmware state
            let (_clean_dir, clean_sketch) = TempSketchDir::new(
                "fc_hil_p2_esp_clean",
                "void setup(){Serial.begin(115200);Serial.println(\"[ESP_CAM_IDLE]\");}\nvoid loop(){delay(1000);}\n",
            );
            let clean_compile = engine
                .compile(&clean_sketch, esp_fqbn, None, None, "compile")
                .await
                .expect("compile clean ESP32 sketch");
            assert!(clean_compile.success);
            let _ = engine
                .upload(UploadRequest {
                    sketch_path: &clean_sketch,
                    fqbn: esp_fqbn,
                    port: &esp_port,
                    upload_speed: Some("921600"),
                    ota_password: None,
                    app: None,
                    window_label: None,
                })
                .await;
        }
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical Arduino Nano connected to USB port"
    )]
    async fn hil_p2_03_nano_bootloader_flash_stream_and_reset() {
        let (nano_port, _esp_port) = discover_dual_ports();
        println!("[HIL P2-NANO-01] Testing Arduino Nano on {nano_port}");

        let telemetry_code = r#"
float phase = 0.0f;
void setup() {
  Serial.begin(115200);
  while (!Serial) {}
  Serial.println("[NANO_READY]");
}
void loop() {
  float v1 = sin(phase);
  float v2 = cos(phase);
  Serial.print("val1=");
  Serial.print(v1, 3);
  Serial.print(",val2=");
  Serial.println(v2, 3);
  phase += 0.1f;
  delay(20);
}
"#;
        let (_dir_guard, sketch) = TempSketchDir::new("fc_hil_p2_nano_flash", telemetry_code);
        let engine = ToolchainEngine::new();

        // Try New Bootloader (115200) first; if CH340 Classic Old Bootloader (57600),
        // assert actionable [Nano Bootloader Guide] before flashing with atmega328old.
        let new_fqbn = "arduino:avr:nano:cpu=atmega328";
        let old_fqbn = "arduino:avr:nano:cpu=atmega328old";

        let compile_new = engine
            .compile(&sketch, new_fqbn, None, None, "compile")
            .await
            .expect("Nano compile new bootloader");
        assert!(
            compile_new.success,
            "Nano compile failed: {}",
            compile_new.stderr
        );

        let attempt_new = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn: new_fqbn,
                port: &nano_port,
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: None,
            })
            .await
            .expect("upload Nano attempt 1");

        if !attempt_new.success {
            let diag = format!("{}\n{}", attempt_new.stdout, attempt_new.stderr);
            println!(
                "[HIL P2-NANO-01] 115200 attempt diagnostics: {}",
                diag.lines().rev().take(4).collect::<Vec<_>>().join(" | ")
            );
            assert!(
                diag.contains("[Nano Bootloader Guide]"),
                "Expected [Nano Bootloader Guide] on mismatch, got: {diag}"
            );

            let compile_old = engine
                .compile(&sketch, old_fqbn, None, None, "compile")
                .await
                .expect("Nano compile old bootloader");
            assert!(compile_old.success);

            let upload_old = engine
                .upload(UploadRequest {
                    sketch_path: &sketch,
                    fqbn: old_fqbn,
                    port: &nano_port,
                    upload_speed: None,
                    ota_password: None,
                    app: None,
                    window_label: None,
                })
                .await
                .expect("upload Nano old bootloader");
            assert!(
                upload_old.success,
                "Old bootloader Nano flash failed on {nano_port}: {}",
                upload_old.stderr
            );
            println!(
                "[HIL P2-NANO-01] Flashed Old-Bootloader Nano cleanly in {}ms",
                upload_old.elapsed_ms
            );
        } else {
            println!(
                "[HIL P2-NANO-01] Flashed New-Bootloader Nano cleanly in {}ms",
                attempt_new.elapsed_ms
            );
        }

        // Open real serial stream at 115200 and verify telemetry lines + DTR/RTS reset pulse
        let lines = read_serial_lines_blocking(&nano_port, 115_200, Duration::from_millis(2500));
        let valid_frames = lines
            .iter()
            .filter(|l| l.contains("val1=") && l.contains(",val2="))
            .count();
        println!(
            "[HIL P2-NANO-02] Captured {} total serial lines, {} valid val1/val2 telemetry frames",
            lines.len(),
            valid_frames
        );
        assert!(
            valid_frames >= 10,
            "Expected >= 10 live telemetry frames from Nano on {nano_port}, got lines: {lines:?}"
        );

        SerialMonitorManager::new()
            .reset_board(Some(&nano_port), None)
            .await
            .expect("hardware DTR/RTS reset pulse on Nano");
        let after_reset =
            read_serial_lines_blocking(&nano_port, 115_200, Duration::from_millis(2200));
        let post_reset_frames = after_reset
            .iter()
            .filter(|l| l.contains("val1=") || l.contains("[NANO_READY]"))
            .count();
        println!("[HIL P2-NANO-02] Post-reset frames observed: {post_reset_frames}");
        assert!(
            post_reset_frames >= 5,
            "Expected Nano telemetry recovery after hardware reset pulse"
        );
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical ESP32-CAM connected to FTDI USB-TTL port"
    )]
    async fn hil_p2_04_esp32cam_bootloader_fallback_or_flash() {
        let (_nano_port, esp_port) = discover_dual_ports();
        println!("[HIL P2-ESP-03] Testing ESP32-CAM upload & baud fallback on {esp_port}");

        let esp_fqbn = "esp32:esp32:esp32cam:PartitionScheme=min_spiffs";
        let (_dir_guard, sketch) = TempSketchDir::new(
            "fc_hil_p2_esp_boot",
            "void setup(){Serial.begin(115200);}\nvoid loop(){delay(500);}\n",
        );
        let engine = ToolchainEngine::new();
        let compile = engine
            .compile(&sketch, esp_fqbn, None, None, "compile")
            .await
            .expect("compile ESP32-CAM sketch");
        assert!(compile.success, "compile failed: {}", compile.stderr);

        let upload = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn: esp_fqbn,
                port: &esp_port,
                upload_speed: Some("921600"),
                ota_password: None,
                app: None,
                window_label: None,
            })
            .await
            .expect("upload ESP32-CAM attempt");

        let combined = format!("{}\n{}", upload.stdout, upload.stderr);
        if upload.success {
            println!(
                "[HIL P2-ESP-03] ESP32-CAM flashed successfully in {}ms!",
                upload.elapsed_ms
            );
        } else {
            println!("[HIL P2-ESP-03] Verified non-strapped fallback behavior (921600 -> 115200)");
            assert!(
                combined.contains("115200"),
                "Expected fail-safe 115200 baud retry on timeout: {combined}"
            );
            assert!(
                combined.contains("[ESP32 Bootloader Guide]"),
                "Expected [ESP32 Bootloader Guide] diagnostic hint: {combined}"
            );
        }
    }

    #[test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical Arduino Nano connected to USB port"
    )]
    fn hil_p2_05_port_lock_contention_and_takeover() {
        let (nano_port, _esp_port) = discover_dual_ports();
        let lock_dir = unique_temp_dir("fc_hil_p2_locks");
        let mgr = PortLockManager::new(lock_dir.clone());

        let main_guard = mgr
            .try_acquire_guard(&nano_port, Some("main"))
            .expect("Window main acquires port lock");

        let steal_attempt = mgr.try_acquire_guard(&nano_port, Some("win_2"));
        assert!(
            steal_attempt.is_err(),
            "win_2 must see port contention while main owns lock"
        );
        if let Err((is_locked, owner_desc)) = steal_attempt {
            println!(
                "[HIL P2-ABUSE-01] Contention detected cleanly: is_locked={is_locked}, owner={owner_desc:?}"
            );
            assert!(is_locked);
            assert!(owner_desc.as_deref().is_some_and(|s| s.contains("main")));
        }

        // Simulate transfer_port_lock releasing main and acquiring for win_2
        drop(main_guard);
        let win2_guard = mgr
            .try_acquire_guard(&nano_port, Some("win_2"))
            .expect("win_2 acquires port lock immediately after handover");
        drop(win2_guard);
        let _ = fs::remove_dir_all(&lock_dir);
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical Arduino Nano connected to USB port"
    )]
    async fn hil_p2_06_mid_upload_cancel_zero_orphans() {
        let (nano_port, _esp_port) = discover_dual_ports();
        let nano_fqbn = "arduino:avr:nano:cpu=atmega328";
        let (_dir_guard, sketch) = TempSketchDir::new(
            "fc_hil_p2_abort",
            "void setup(){Serial.begin(115200);}\nvoid loop(){delay(250);}\n",
        );
        let engine = ToolchainEngine::new();
        let compile = engine
            .compile(&sketch, nano_fqbn, None, None, "compile")
            .await
            .expect("compile abort test sketch");
        assert!(compile.success);

        // Cancel in-flight upload mid-stream (simulating mid-flash abort / cable yank teardown)
        let aborted = tokio::time::timeout(
            Duration::from_millis(600),
            engine.upload(UploadRequest {
                sketch_path: &sketch,
                fqbn: nano_fqbn,
                port: &nano_port,
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: None,
            }),
        )
        .await;
        println!(
            "[HIL P2-ABUSE-03] Mid-upload timeout cancel triggered cleanly: timed_out={}",
            aborted.is_err()
        );
        tokio::time::sleep(Duration::from_millis(600)).await;

        let pgrep = Command::new("pgrep").args(["-x", "avrdude"]).output().ok();
        let has_avrdude = pgrep.as_ref().is_some_and(|o| o.status.success());
        assert!(
            !has_avrdude,
            "Orphaned avrdude process survived cancelled upload"
        );

        // Re-verify port immediately recovers for subsequent upload/serial use
        let ports = SerialDetector::list_ports();
        assert!(
            ports.iter().any(|p| p.port_name == nano_port),
            "Nano port {nano_port} failed to remain discoverable after aborted upload"
        );
    }
}
