mod common;

#[cfg(test)]
mod hil_phase1 {
    use super::common::unique_temp_dir;
    use flashcode_lib::engine::pin_scanner::scan_sketch_pins;
    use flashcode_lib::engine::serial::SerialDetector;
    use flashcode_lib::engine::toolchain::ToolchainEngine;
    use std::fs;
    use std::time::Instant;

    #[test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires physical Arduino Nano & ESP32-CAM connected to USB ports"
    )]
    fn hil_p1_01_dual_port_discovery_stability() {
        for attempt in 1..=10 {
            let start = Instant::now();
            let ports = SerialDetector::list_ports();
            let elapsed_ms = start.elapsed().as_millis();
            println!(
                "[HIL P1] Poll #{attempt}: detected {} port(s) in {elapsed_ms}ms: {:?}",
                ports.len(),
                ports.iter().map(|p| &p.port_name).collect::<Vec<_>>()
            );
            assert!(
                ports.len() >= 2,
                "Expected >= 2 connected USB boards on poll #{attempt}, found {}",
                ports.len()
            );
            assert!(
                ports
                    .iter()
                    .any(|p| p.port_name.contains("ttyUSB") || p.port_name.contains("ttyACM")),
                "Expected ttyUSB/ttyACM device paths"
            );
            assert!(
                elapsed_ms < 500,
                "Port polling took unexpectedly long: {elapsed_ms}ms"
            );
        }
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed arduino:avr and esp32:esp32 cores"
    )]
    async fn hil_p1_02_board_configs_and_pin_scanner() {
        let nano_opts = ToolchainEngine::get_board_options("arduino:avr:nano").await;
        println!(
            "[HIL P1] Nano options: {:?}",
            nano_opts.iter().map(|o| &o.option).collect::<Vec<_>>()
        );
        assert!(
            nano_opts.iter().any(|o| o.option == "cpu"),
            "Arduino Nano should expose 'cpu' bootloader option"
        );

        let cam_opts = ToolchainEngine::get_board_options("esp32:esp32:esp32cam").await;
        println!(
            "[HIL P1] ESP32-CAM options: {:?}",
            cam_opts.iter().map(|o| &o.option).collect::<Vec<_>>()
        );
        assert!(
            cam_opts.iter().any(|o| o.option == "PartitionScheme"),
            "AI Thinker ESP32-CAM should expose 'PartitionScheme' option"
        );

        let dir = unique_temp_dir("fc_hil_p1");
        let sketch = dir.join("fc_hil_p1.ino");
        fs::write(
            &sketch,
            "#define LED_PIN 34\nvoid setup() { pinMode(LED_PIN, OUTPUT); }\nvoid loop() {}\n",
        )
        .expect("write test sketch");

        let report = scan_sketch_pins(dir.to_string_lossy().as_ref(), "esp32:esp32:esp32cam")
            .expect("scan_sketch_pins should succeed");
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(report.conflict_count, 1);
        assert_eq!(report.diagnostics[0].pin, 34);
    }
}

#[cfg(all(feature = "hardware-hil", unix))]
mod hil_phase1_hardware {
    use flashcode_lib::engine::backtrace::decode_backtrace_addresses;
    use flashcode_lib::engine::memory_analyzer::analyze_firmware_memory;
    use flashcode_lib::engine::serial::port_io::{configure_termios, set_unix_modem_line};
    use flashcode_lib::engine::serial::utf8::StreamingUtf8Decoder;
    use flashcode_lib::engine::serial::SerialDetector;
    use flashcode_lib::engine::toolchain::runner::UploadRequest;
    use flashcode_lib::engine::toolchain::{find_elf_in_build_dir, ToolchainEngine};
    use std::io::{Read, Write};
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::io::AsRawFd;
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::{Duration, Instant};

    fn firmware_dir(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("local")
            .join("testing")
            .join("harness")
            .join("firmware")
            .join(name)
    }

    fn open_flashcode_serial(port_name: &str) -> Result<std::fs::File, String> {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY)
            .open(port_name)
            .map_err(|e| format!("open {port_name}: {e}"))?;
        configure_termios(file.as_raw_fd(), 115200)?;
        Ok(file)
    }

    fn probe_port_banner(port_name: &str, timeout: Duration) -> Option<String> {
        let mut file = open_flashcode_serial(port_name).ok()?;
        std::thread::sleep(Duration::from_millis(600));
        let mut sink = [0u8; 1024];
        while let Ok(n) = file.read(&mut sink) {
            if n == 0 {
                break;
            }
        }

        let deadline = Instant::now() + timeout;
        let mut acc = String::new();
        while Instant::now() < deadline {
            let _ = file.write_all(b"PING\n");
            let _ = file.flush();
            std::thread::sleep(Duration::from_millis(120));
            let mut buf = [0u8; 256];
            while let Ok(n) = file.read(&mut buf) {
                if n == 0 {
                    break;
                }
                acc.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
            if acc.contains("PONG:NANO_AVR:") || acc.contains("PONG:ESP32_CAM:") {
                return Some(acc);
            }
        }
        println!("[HIL P1] Probe timeout on {port_name}; received: {:?}", acc);
        None
    }

    fn discover_dual_boards() -> (String, String) {
        let ports = SerialDetector::list_ports();
        assert!(
            ports.len() >= 2,
            "Expected >= 2 serial ports, found {}",
            ports.len()
        );
        for p in &ports {
            println!(
                "[HIL P1] Port {} | vid={:?} pid={:?} | desc={}",
                p.port_name, p.vendor_id, p.product_id, p.description
            );
            assert!(
                p.vendor_id.is_some() && p.product_id.is_some(),
                "GAP-02 regression: {} missing vendor_id/product_id",
                p.port_name
            );
        }

        let mut nano_port = std::env::var("FLASHCODE_NANO_PORT").ok();
        let mut esp_port = std::env::var("FLASHCODE_ESP32_PORT").ok();

        for p in &ports {
            if nano_port.is_some() && esp_port.is_some() {
                break;
            }
            if let Some(banner) = probe_port_banner(&p.port_name, Duration::from_secs(4)) {
                if banner.contains("PONG:NANO_AVR:") && nano_port.is_none() {
                    nano_port = Some(p.port_name.clone());
                } else if banner.contains("PONG:ESP32_CAM:") && esp_port.is_none() {
                    esp_port = Some(p.port_name.clone());
                }
            }
        }

        (
            nano_port.expect("Nano port not discovered via PING"),
            esp_port.expect("ESP32-CAM port not discovered via PING"),
        )
    }

    #[test]
    fn phase1_port_discovery() {
        let (nano, esp) = discover_dual_boards();
        println!("[HIL P1] Discovered Nano={nano}, ESP32-CAM={esp}");
        assert_ne!(nano, esp);
    }

    #[tokio::test]
    async fn hil_phase1_torture() {
        let (nano_port, esp_port) = discover_dual_boards();
        let engine = ToolchainEngine::new();
        let nano_dir = firmware_dir("nano_torture");
        let esp_dir = firmware_dir("esp32cam_torture");

        // 0. Compile Nano & ESP32-CAM via ToolchainEngine and validate memory_analyzer (95-99%)
        let nano_build = engine
            .compile(
                &nano_dir,
                "arduino:avr:nano:cpu=atmega328",
                None,
                None,
                "compile",
            )
            .await
            .expect("compile nano_torture");
        assert!(
            nano_build.success,
            "nano_torture compile failed: {}",
            nano_build.stderr
        );
        let nano_build_dir =
            ToolchainEngine::get_build_dir(&nano_dir, "arduino:avr:nano:cpu=atmega328");
        let nano_elf = find_elf_in_build_dir(&nano_build_dir).expect("nano ELF");
        let mem_report = analyze_firmware_memory(
            nano_elf.to_string_lossy().to_string(),
            "arduino:avr:nano:cpu=atmega328".to_string(),
        )
        .await
        .expect("analyze nano memory");
        let flash_pct = mem_report.flash_percent.expect("flash_percent");
        let ram_pct = mem_report.ram_percent.expect("ram_percent");
        println!(
            "[HIL P1] Nano memory report: flash={:.1}% ({}/{:?} B), ram={:.1}% ({}/{:?} B), top_consumers={}",
            flash_pct,
            mem_report.flash_used_bytes,
            mem_report.flash_limit_bytes,
            ram_pct,
            mem_report.ram_used_bytes,
            mem_report.ram_limit_bytes,
            mem_report.top_consumers.len()
        );
        assert!(
            (95.0..=99.5).contains(&flash_pct),
            "Expected Nano flash_percent in 95.0..=99.5, got {flash_pct}"
        );
        assert!(
            (95.0..=99.5).contains(&ram_pct),
            "Expected Nano ram_percent in 95.0..=99.5, got {ram_pct}"
        );
        assert!(
            !mem_report.top_consumers.is_empty(),
            "Expected avr-nm top consumers"
        );

        let esp_build = engine
            .compile(&esp_dir, "esp32:esp32:esp32cam", None, None, "compile")
            .await
            .expect("compile esp32cam_torture");
        assert!(
            esp_build.success,
            "esp32cam_torture compile failed: {}",
            esp_build.stderr
        );
        let esp_build_dir = ToolchainEngine::get_build_dir(&esp_dir, "esp32:esp32:esp32cam");
        let esp_elf = find_elf_in_build_dir(&esp_build_dir).expect("esp32 ELF");

        // P1-E01: Nano 100.1%+ SRAM overflow returns cleanly without panicking
        {
            let overflow_dir =
                std::env::temp_dir().join(format!("fc_p1_e01_{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&overflow_dir);
            std::fs::create_dir_all(&overflow_dir).expect("create overflow dir");
            std::fs::write(
                overflow_dir.join("fc_p1_e01.ino"),
                "static volatile uint8_t sram_boom[2500];\nvoid setup(){ sram_boom[0]=1; }\nvoid loop(){}\n",
            )
            .expect("write overflow sketch");
            let overflow_res = engine
                .compile(
                    &overflow_dir,
                    "arduino:avr:nano:cpu=atmega328",
                    None,
                    None,
                    "compile",
                )
                .await
                .expect("overflow compile returns Ok(BuildResult)");
            let _ = std::fs::remove_dir_all(&overflow_dir);
            assert!(
                !overflow_res.success,
                "Expected SRAM overflow sketch to fail cleanly"
            );
            println!("[HIL P1] P1-E01 SRAM overflow rejected cleanly");
        }

        // 1. Nano DTR reset latency <= 3000ms across 5/5 resets
        for i in 1..=5 {
            let mut port = open_flashcode_serial(&nano_port).expect("open nano port");
            let start = Instant::now();
            unsafe {
                let _ = set_unix_modem_line(port.as_raw_fd(), libc::TIOCM_DTR, false);
                std::thread::sleep(Duration::from_millis(50));
                let _ = set_unix_modem_line(port.as_raw_fd(), libc::TIOCM_DTR, true);
            }

            let mut decoder = StreamingUtf8Decoder::new();
            let mut acc = String::new();
            let mut ready = false;
            while start.elapsed() < Duration::from_millis(3000) {
                let mut buf = [0u8; 256];
                if let Ok(n) = port.read(&mut buf) {
                    if n > 0 {
                        decoder.push_bytes(&buf[..n]);
                        if let Some(s) = decoder.decode_available() {
                            acc.push_str(&s);
                        }
                        if acc.contains("BOOT:NANO_READY") {
                            ready = true;
                            break;
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let elapsed = start.elapsed().as_millis();
            println!("[HIL P1] Nano DTR reset #{i}/5 ready={ready} in {elapsed}ms");
            assert!(
                ready,
                "Nano did not emit BOOT:NANO_READY within 3000ms on reset #{i}"
            );
            drop(port);
            std::thread::sleep(Duration::from_millis(100));
        }

        // 2. NOISE + BINARY UTF-8 survival on Nano
        {
            let mut port =
                open_flashcode_serial(&nano_port).expect("open nano port for NOISE/BINARY");
            std::thread::sleep(Duration::from_millis(1600));
            let _ = port.write_all(b"NOISE\n");
            let _ = port.flush();
            let mut decoder = StreamingUtf8Decoder::new();
            let mut out = String::new();
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_millis(600) {
                let mut buf = [0u8; 128];
                if let Ok(n) = port.read(&mut buf) {
                    if n > 0 {
                        decoder.push_bytes(&buf[..n]);
                        if let Some(s) = decoder.decode_available() {
                            out.push_str(&s);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = port.write_all(b"STOP\n");
            let _ = port.flush();
            assert!(!out.is_empty(), "Expected NOISE output from Nano");
        }

        // 3. ESP32-CAM CRASH_PANIC -> Backtrace -> addr2line resolution
        {
            let mut port =
                open_flashcode_serial(&esp_port).expect("open esp32 port for CRASH_PANIC");
            std::thread::sleep(Duration::from_millis(600));
            let mut drain = [0u8; 1024];
            while let Ok(n) = port.read(&mut drain) {
                if n == 0 {
                    break;
                }
            }
            let _ = port.write_all(b"STOP\n");
            let _ = port.flush();
            std::thread::sleep(Duration::from_millis(100));
            let _ = port.write_all(b"CRASH_PANIC\n");
            let _ = port.flush();

            let mut acc = String::new();
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_secs(4) {
                let mut buf = [0u8; 512];
                if let Ok(n) = port.read(&mut buf) {
                    if n > 0 {
                        acc.push_str(&String::from_utf8_lossy(&buf[..n]));
                        if acc.contains("Backtrace:") && acc.contains("ELF file SHA256") {
                            break;
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            println!("[HIL P1] ESP32-CAM panic log:\n{acc}");
            assert!(
                acc.contains("Backtrace:"),
                "Expected Backtrace: in ESP32-CAM panic output"
            );

            let bt_line = acc
                .lines()
                .find(|l| l.contains("Backtrace:"))
                .expect("Backtrace line");
            let addrs: Vec<String> = bt_line
                .split_whitespace()
                .filter_map(|tok| tok.split(':').next())
                .filter(|a| a.starts_with("0x40"))
                .map(str::to_string)
                .collect();
            assert!(!addrs.is_empty(), "Expected 0x40... addresses in Backtrace");

            let decoded_frames = decode_backtrace_addresses(
                "esp32:esp32:esp32cam".to_string(),
                esp_elf.to_string_lossy().to_string(),
                addrs,
            )
            .await
            .expect("decode_backtrace_addresses should succeed");
            println!("[HIL P1] decode_backtrace_addresses frames: {decoded_frames:?}");
            assert!(
                decoded_frames.iter().any(|f| {
                    f.function_name.contains("trigger_null_deref_panic")
                        && f.file_path
                            .as_deref()
                            .is_some_and(|p| p.contains("esp32cam_torture.ino"))
                        && f.line.is_some()
                }),
                "Expected resolved frame containing trigger_null_deref_panic and esp32cam_torture.ino:<line>"
            );
        }
    }

    #[tokio::test]
    async fn hil_phase2_concurrent_flash() {
        let (nano_port, esp_port) = discover_dual_boards();
        let engine = ToolchainEngine::new();
        let nano_dir = firmware_dir("nano_torture");
        let esp_dir = firmware_dir("esp32cam_torture");

        // 1. Verify ccache cold vs warm build speedup on ESP32-CAM
        let esp_build_dir = ToolchainEngine::get_build_dir(&esp_dir, "esp32:esp32:esp32cam");
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        let fc_ccache_dir = PathBuf::from(&home)
            .join(".cache")
            .join("flashcode")
            .join("ccache");
        let _ = Command::new("ccache")
            .env("CCACHE_DIR", &fc_ccache_dir)
            .arg("-C")
            .status();
        let _ = std::fs::remove_dir_all(&esp_build_dir);
        let cold = engine
            .compile(&esp_dir, "esp32:esp32:esp32cam", None, None, "compile")
            .await
            .expect("cold esp32 compile");
        assert!(cold.success, "cold esp32 compile failed: {}", cold.stderr);

        let _ = std::fs::remove_dir_all(&esp_build_dir);
        let warm = engine
            .compile(&esp_dir, "esp32:esp32:esp32cam", None, None, "compile")
            .await
            .expect("warm esp32 compile");
        assert!(warm.success, "warm esp32 compile failed: {}", warm.stderr);
        println!(
            "[HIL P1] ESP32-CAM ccache timing: cold={}ms, warm={}ms (ccache_used={})",
            cold.elapsed_ms, warm.elapsed_ms, warm.ccache_used
        );
        assert!(warm.ccache_used, "Expected ccache_used == true");
        assert!(
            warm.elapsed_ms * 2 <= cold.elapsed_ms,
            "Expected warm build ({}ms) <= 50% of cold build ({}ms)",
            warm.elapsed_ms,
            cold.elapsed_ms
        );

        // 2. Concurrent dual-board compile + upload (Nano + ESP32-CAM simultaneously)
        let nano_build_dir =
            ToolchainEngine::get_build_dir(&nano_dir, "arduino:avr:nano:cpu=atmega328");
        assert_ne!(nano_build_dir, esp_build_dir);

        let (nano_cmp, esp_cmp) = tokio::join!(
            engine.compile(
                &nano_dir,
                "arduino:avr:nano:cpu=atmega328",
                None,
                None,
                "compile"
            ),
            engine.compile(&esp_dir, "esp32:esp32:esp32cam", None, None, "compile"),
        );
        let nano_cmp = nano_cmp.expect("concurrent nano compile");
        let esp_cmp = esp_cmp.expect("concurrent esp32 compile");
        assert!(
            nano_cmp.success,
            "concurrent nano compile failed: {}",
            nano_cmp.stderr
        );
        assert!(
            esp_cmp.success,
            "concurrent esp32 compile failed: {}",
            esp_cmp.stderr
        );

        let (nano_up, esp_up) = tokio::join!(
            engine.upload(UploadRequest {
                sketch_path: &nano_dir,
                fqbn: "arduino:avr:nano:cpu=atmega328",
                port: &nano_port,
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: Some("win_nano"),
            }),
            engine.upload(UploadRequest {
                sketch_path: &esp_dir,
                fqbn: "esp32:esp32:esp32cam",
                port: &esp_port,
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: Some("win_esp"),
            }),
        );
        let nano_up = nano_up.expect("concurrent nano upload");
        let esp_up = esp_up.expect("concurrent esp32 upload");
        println!(
            "[HIL P1] Concurrent upload: nano_ok={} ({}ms), esp_ok={} ({}ms)",
            nano_up.success, nano_up.elapsed_ms, esp_up.success, esp_up.elapsed_ms
        );
        assert!(
            nano_up.success,
            "concurrent nano upload failed: {}",
            nano_up.stderr
        );
        assert!(
            esp_up.success,
            "concurrent esp32 upload failed: {}",
            esp_up.stderr
        );
    }
}
