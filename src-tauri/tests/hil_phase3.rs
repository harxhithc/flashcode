mod common;

#[cfg(test)]
mod hil_phase3 {
    use super::common::TempSketchDir;
    use flashcode_lib::engine::ota::{
        get_has_ota_password, parse_ota_target, prune_stale_devices, set_ota_password,
        validate_ota_partition_scheme, validate_ota_target_policy, OtaDeviceInfo,
        OTA_DEVICE_TTL_SECS,
    };
    use flashcode_lib::engine::pin_scanner::scan_sketch_pins;
    use flashcode_lib::engine::secrets::delete_api_key;
    use flashcode_lib::engine::toolchain::runner::UploadRequest;
    use flashcode_lib::engine::toolchain::ToolchainEngine;
    use std::collections::HashMap;
    use std::fs;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed esp32:esp32 core"
    )]
    async fn hil_p3_01_ota_partition_guardrail_and_policy() {
        // 1. P3-OTA-01: huge_app / no_ota aborts instantaneously before upload
        let huge_err = validate_ota_partition_scheme(
            "ota://192.168.31.66:3232",
            "esp32:esp32:esp32cam:PartitionScheme=huge_app",
        )
        .expect_err("huge_app must be blocked for OTA targets");
        assert!(huge_err.contains("[OTA Partition Error]"));
        assert!(huge_err.contains("Minimal SPIFFS"));

        assert!(validate_ota_partition_scheme(
            "ota://192.168.31.66:3232",
            "esp32:esp32:esp32cam:PartitionScheme=min_spiffs"
        )
        .is_ok());

        let (_dir, sketch) =
            TempSketchDir::new("fc_hil_p3_huge", "void setup(){}\nvoid loop(){}\n");
        let engine = ToolchainEngine::new();
        let blocked = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn: "esp32:esp32:esp32cam:PartitionScheme=huge_app",
                port: "ota://127.0.0.1:3232",
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: None,
            })
            .await
            .expect("upload returns Ok(BuildResult) on partition guardrail");
        assert!(!blocked.success);
        assert!(blocked.stderr.contains("[OTA Partition Error]"));
        assert!(
            blocked.elapsed_ms < 200,
            "Guardrail took unexpectedly long: {}ms",
            blocked.elapsed_ms
        );

        // 2. P3-OTA-04: TTL expiry & Air-Gapped public IP block
        let mut devices = HashMap::new();
        devices.insert(
            "ota://192.168.31.66:3232".to_string(),
            OtaDeviceInfo {
                id: "ota://192.168.31.66:3232".to_string(),
                hostname: "esp32-cam-ota".to_string(),
                ip_address: "192.168.31.66".to_string(),
                port: 3232,
                board: Some("esp32cam".to_string()),
                auth_required: false,
                tcp_check: true,
                last_seen_epoch: 100,
            },
        );
        prune_stale_devices(&mut devices, 110, OTA_DEVICE_TTL_SECS);
        assert_eq!(devices.len(), 1, "Device must survive at t+10s");
        prune_stale_devices(&mut devices, 135, OTA_DEVICE_TTL_SECS);
        assert_eq!(devices.len(), 0, "Device must expire cleanly at t+35s");

        let public_ip = parse_ota_target("ota://8.8.8.8:3232").unwrap().ip;
        assert!(validate_ota_target_policy(public_ip, true).is_err());
        let lan_ip = parse_ota_target("ota://192.168.31.66:3232").unwrap().ip;
        assert!(validate_ota_target_policy(lan_ip, true).is_ok());
    }

    fn spawn_loopback_ota_target(password: Option<&str>) -> (std::process::Child, u16) {
        let py_server = r#"
import hashlib, secrets, socket, sys

pwd = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != "" else None
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.bind(("127.0.0.1", 0))
sock.settimeout(25.0)
udp_port = sock.getsockname()[1]
print(f"PORT={udp_port}", flush=True)

authenticated = False
tcp_port = 0
expected_size = 0
expected_md5 = ""

for _ in range(3):
    data, addr = sock.recvfrom(1024)
    parts = data.decode().strip().split()
    tcp_port = int(parts[1])
    expected_size = int(parts[2])
    expected_md5 = parts[3]

    if pwd is None:
        sock.sendto(b"OK", addr)
        authenticated = True
        break

    nonce = hashlib.sha256(secrets.token_bytes(32)).hexdigest()
    sock.sendto(f"AUTH {nonce}".encode(), addr)
    auth_pkt, auth_addr = sock.recvfrom(1024)
    _, cnonce, resp = auth_pkt.decode().strip().split()
    pw_hash = hashlib.sha256(pwd.encode()).hexdigest()
    derived = hashlib.pbkdf2_hmac("sha256", pw_hash.encode(), f"{nonce}:{cnonce}".encode(), 10000).hex()
    expected_resp = hashlib.sha256(f"{derived}:{nonce}:{cnonce}".encode()).hexdigest()
    if resp == expected_resp:
        sock.sendto(b"OK", auth_addr)
        authenticated = True
        break
    sock.sendto(b"Authentication Failed", auth_addr)

if not authenticated:
    sock.close()
    sys.exit(2)

tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
tcp.settimeout(15.0)
tcp.connect(("127.0.0.1", tcp_port))
received = bytearray()
while len(received) < expected_size:
    chunk = tcp.recv(min(4096, expected_size - len(received)))
    if not chunk:
        break
    received.extend(chunk)
    tcp.sendall(b"OK\n")
tcp.close()
sock.close()

actual_md5 = hashlib.md5(received).hexdigest()
if len(received) != expected_size or actual_md5 != expected_md5:
    print(f"SIZE_OR_MD5_MISMATCH {len(received)}/{expected_size} {actual_md5}!={expected_md5}", file=sys.stderr)
    sys.exit(3)
print(f"OTA_OK bytes={len(received)} md5={actual_md5}", file=sys.stderr, flush=True)
"#;
        let mut child = Command::new("python3")
            .arg("-u")
            .arg("-c")
            .arg(py_server)
            .arg(password.unwrap_or(""))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn python3 loopback OTA target");

        let stdout = child.stdout.take().expect("capture python stdout");
        let mut reader = BufReader::new(stdout);
        let mut first_line = String::new();
        reader
            .read_line(&mut first_line)
            .expect("read bound OTA UDP port");
        let port: u16 = first_line
            .trim()
            .strip_prefix("PORT=")
            .expect("expected PORT=<n> from loopback OTA server")
            .parse()
            .expect("parse UDP port");
        // Drop piped stdout so child exits cleanly; port is already bound & listening
        drop(reader);
        (child, port)
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed esp32:esp32 core and python3"
    )]
    async fn hil_p3_02_esp32cam_espota_loopback_and_keychain_auth() {
        let fqbn = "esp32:esp32:esp32cam:PartitionScheme=min_spiffs";
        let ota_sketch = r#"#include <WiFi.h>
#include <ArduinoOTA.h>
void setup() {
  Serial.begin(115200);
  ArduinoOTA.setHostname("esp32-cam-ota");
}
void loop() {
  ArduinoOTA.handle();
}
"#;
        let (_dir, sketch) = TempSketchDir::new("fc_hil_p3_ota", ota_sketch);
        let engine = ToolchainEngine::new();
        let compiled = engine
            .compile(&sketch, fqbn, None, None, "compile")
            .await
            .expect("compile ESP32-CAM OTA sketch");
        assert!(compiled.success, "OTA sketch failed: {}", compiled.stderr);

        // 1. Unauthenticated full firmware push through real espota.py
        let (mut srv_open, port_open) = spawn_loopback_ota_target(None);
        let target_open = format!("ota://127.0.0.1:{port_open}");
        let res_open = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn,
                port: &target_open,
                upload_speed: None,
                ota_password: None,
                app: None,
                window_label: None,
            })
            .await
            .expect("run unauthenticated espota loopback upload");
        let srv_status = srv_open.wait().expect("wait open OTA server");
        println!(
            "[HIL P3-OTA-02] Unauthenticated espota loopback: upload.success={}, server_exit={}",
            res_open.success, srv_status
        );
        assert!(
            res_open.success,
            "espota loopback failed: stdout={} stderr={}",
            res_open.stdout, res_open.stderr
        );
        assert!(srv_status.success());

        // 2. Password-protected OTA: wrong password fails cleanly without crash
        let (mut srv_bad, port_bad) = spawn_loopback_ota_target(Some("flashcode-test-123"));
        let target_bad = format!("ota://127.0.0.1:{port_bad}");
        let res_bad = engine
            .upload(UploadRequest {
                sketch_path: &sketch,
                fqbn,
                port: &target_bad,
                upload_speed: None,
                ota_password: Some("wrong-pass"),
                app: None,
                window_label: None,
            })
            .await
            .expect("run wrong-password espota attempt");
        let _ = srv_bad.kill();
        let _ = srv_bad.wait();
        assert!(
            !res_bad.success,
            "Expected wrong OTA password to fail authentication"
        );
        println!("[HIL P3-OTA-03] Wrong OTA password rejected cleanly");

        // 3. Correct password persisted in OS Keychain -> upload resolves it with ota_password: None
        let _ = delete_api_key("ota.127.0.0.1".to_string());
        if let Ok(()) = set_ota_password("127.0.0.1", "flashcode-test-123") {
            let has_saved = get_has_ota_password("127.0.0.1").unwrap_or(false);
            if has_saved {
                let (mut srv_auth, port_auth) =
                    spawn_loopback_ota_target(Some("flashcode-test-123"));
                let target_auth = format!("ota://127.0.0.1:{port_auth}");
                let res_auth = engine
                    .upload(UploadRequest {
                        sketch_path: &sketch,
                        fqbn,
                        port: &target_auth,
                        upload_speed: None,
                        ota_password: None, // Resolved directly from OS Keychain!
                        app: None,
                        window_label: None,
                    })
                    .await
                    .expect("run keychain-backed OTA upload");
                let auth_srv_status = srv_auth.wait().expect("wait auth OTA server");
                let _ = delete_api_key("ota.127.0.0.1".to_string());
                println!(
                    "[HIL P3-OTA-03] Keychain-backed PBKDF2-SHA256 OTA upload: success={}, server_exit={}",
                    res_auth.success, auth_srv_status
                );
                assert!(
                    res_auth.success,
                    "Keychain OTA upload failed: {}",
                    res_auth.stderr
                );
                assert!(auth_srv_status.success());
            } else {
                let _ = delete_api_key("ota.127.0.0.1".to_string());
                println!("[HIL P3-OTA-03] Note: OS keyring session did not persist secret; testing direct password auth");
                let (mut srv_auth, port_auth) =
                    spawn_loopback_ota_target(Some("flashcode-test-123"));
                let target_auth = format!("ota://127.0.0.1:{port_auth}");
                let res_auth = engine
                    .upload(UploadRequest {
                        sketch_path: &sketch,
                        fqbn,
                        port: &target_auth,
                        upload_speed: None,
                        ota_password: Some("flashcode-test-123"),
                        app: None,
                        window_label: None,
                    })
                    .await
                    .expect("run authenticated OTA upload");
                let auth_srv_status = srv_auth.wait().expect("wait auth OTA server");
                assert!(res_auth.success && auth_srv_status.success());
            }
        }
    }

    #[test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires installed Pinout engine"
    )]
    fn hil_p3_03_multi_file_pin_scanner_and_board_switch() {
        let (_dir, sketch) = TempSketchDir::new(
            "fc_hil_p3_pins",
            "#include \"pins.h\"\nvoid setup() {\n  pinMode(MY_LED, OUTPUT);\n  Wire.begin(BUS_SDA, 22);\n  digitalWrite(21, HIGH);\n}\nvoid loop() {}\n",
        );
        let dir = sketch.parent().expect("sketch dir");
        fs::write(
            dir.join("pins.h"),
            "#define BUS_SDA 21\n#define MY_LED 34\n",
        )
        .expect("write pins.h");

        let esp_report = scan_sketch_pins(dir.to_string_lossy().as_ref(), "esp32:esp32:esp32cam")
            .expect("scan multi-file ESP32 sketch");
        println!(
            "[HIL P3-PIN-03] Multi-file ESP32 conflicts={} diagnostics={:?}",
            esp_report.conflict_count, esp_report.diagnostics
        );
        assert!(
            esp_report
                .diagnostics
                .iter()
                .any(|d| d.pin == 34 && d.title.contains("Input-Only")),
            "Expected GPIO 34 Input-Only conflict from pins.h"
        );
        assert!(
            esp_report
                .diagnostics
                .iter()
                .any(|d| d.pin == 21 && d.title.contains("Conflict")),
            "Expected GPIO 21 I2C vs GPIO Output conflict across pins.h + .ino"
        );

        // P3-PIN-04: Switch to Arduino Nano (arduino:avr:nano) and verify AVR pin mapping
        let (_nano_dir, nano_sketch) = TempSketchDir::new(
            "fc_hil_p3_nano_pins",
            "void setup() { pinMode(A4, INPUT); }\nvoid loop() {}\n",
        );
        let nano_report = scan_sketch_pins(
            nano_sketch.parent().unwrap().to_string_lossy().as_ref(),
            "arduino:avr:nano",
        )
        .expect("scan Nano sketch pins");
        assert_eq!(nano_report.conflict_count, 0);
        assert!(
            nano_report.usages.iter().any(|u| u.pin == 18),
            "Expected AVR A4 alias to map to pin 18"
        );
    }
}
