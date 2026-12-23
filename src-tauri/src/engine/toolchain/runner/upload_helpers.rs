use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::toolchain::ToolchainEngine;
use std::path::{Path, PathBuf};

impl ToolchainEngine {
    pub(super) fn resolve_local_ip_for_target(
        target_ip: std::net::IpAddr,
        port: u16,
    ) -> Option<String> {
        let bind_addr = if target_ip.is_ipv6() {
            "[::]:0"
        } else {
            "0.0.0.0:0"
        };
        let sock = std::net::UdpSocket::bind(bind_addr).ok()?;
        sock.connect((target_ip, port)).ok()?;
        Some(sock.local_addr().ok()?.ip().to_string())
    }

    pub(super) fn find_espota_script(fqbn: &str) -> Option<PathBuf> {
        let lower = fqbn.to_lowercase();
        let (pkg, arch) = if lower.contains("esp32") {
            ("esp32", "esp32")
        } else if lower.contains("esp8266") {
            ("esp8266", "esp8266")
        } else {
            return None;
        };

        for base in resolve_arduino_data_dirs() {
            let hw_dir = base.join("packages").join(pkg).join("hardware").join(arch);
            if let Ok(entries) = std::fs::read_dir(&hw_dir) {
                let mut candidates: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("tools").join("espota.py"))
                    .filter(|p| p.is_file())
                    .collect();
                candidates.sort();
                if let Some(latest) = candidates.pop() {
                    return Some(latest);
                }
            }
        }
        None
    }

    pub(super) fn find_firmware_bin(build_dir: &Path) -> Option<PathBuf> {
        let entries = std::fs::read_dir(build_dir).ok()?;
        let mut ino_bin: Option<PathBuf> = None;
        let mut fallback_bin: Option<PathBuf> = None;

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !name.ends_with(".bin")
                || name.contains("bootloader")
                || name.contains("partitions")
                || name.contains("boot_app0")
                || name.ends_with(".merged.bin")
            {
                continue;
            }
            if name.ends_with(".ino.bin") {
                ino_bin = Some(path);
                break;
            }
            if fallback_bin.is_none() {
                fallback_bin = Some(path);
            }
        }

        ino_bin.or(fallback_bin)
    }

    pub(crate) fn match_upload_diagnostic(
        fqbn_lower: &str,
        is_ota: bool,
        port: &str,
        stdout: &str,
        stderr: &str,
    ) -> Option<String> {
        Self::match_upload_diagnostic_for_os(
            fqbn_lower,
            is_ota,
            port,
            stdout,
            stderr,
            std::env::consts::OS,
        )
    }

    pub(crate) fn match_upload_diagnostic_for_os(
        fqbn_lower: &str,
        is_ota: bool,
        port: &str,
        stdout: &str,
        stderr: &str,
        os: &str,
    ) -> Option<String> {
        let is_esp = fqbn_lower.contains("esp32") || fqbn_lower.contains("esp8266");
        let diag_lower = format!("{}\n{}", stdout, stderr).to_lowercase();
        if diag_lower.contains("permission denied") || diag_lower.contains("errno 13") {
            let hint = match os {
                "windows" => "On Windows, close other apps using this COM port and verify CH340/CP210x/FTDI drivers in Device Manager.",
                "macos" => "On macOS, close competing serial apps and check USB-serial drivers or cable connections.",
                _ => "On Linux, grant serial access: sudo usermod -a -G dialout $USER (Debian/Ubuntu) or sudo usermod -a -G uucp $USER (Arch/Fedora), then log out and back in.",
            };
            Some(format!(
                "[Permission Error] Insufficient permissions to access {}. {}",
                port, hint
            ))
        } else if diag_lower.contains("device or resource busy")
            || diag_lower.contains("access is denied")
            || (diag_lower.contains("could not open port") && diag_lower.contains("busy"))
        {
            Some(format!(
                "[Port Busy] Port {} is locked by another application. Close other serial monitors and retry.",
                port
            ))
        } else if fqbn_lower.starts_with("arduino:avr:nano")
            && !fqbn_lower.contains("atmega328old")
            && (diag_lower.contains("stk500_getsync")
                || diag_lower.contains("not in sync")
                || diag_lower.contains("programmer is not responding"))
        {
            Some(
                "[Nano Bootloader Guide] Board sync failed at 115200 baud. If using a Nano clone/classic Nano, click 'Config' next to the board selector and switch Processor to 'ATmega328P (Old Bootloader)' (57600 baud)."
                    .to_string(),
            )
        } else if is_ota && diag_lower.contains("no response from device") {
            let firewall_hint = match os {
                "windows" => "Also ensure Windows Defender Firewall allows inbound LAN TCP traffic for python.exe / FlashCode.",
                "macos" => "Also allow Local Network access and inbound connections in macOS System Settings -> Privacy & Security.",
                _ => "Also ensure Linux UFW allows LAN TCP ports 10000:60000.",
            };
            Some(format!(
                "[OTA Troubleshooting] Device replied OK to the invitation, but never opened the TCP transfer. Most common cause: the board was previously flashed with a 'No OTA' partition scheme (e.g. ESP32-CAM default 'Huge APP (3MB No OTA)'). Fix: open 'Config' next to the board selector, set Partition Scheme to 'Minimal SPIFFS (with OTA)' or 'Default 4MB', and flash once over USB. ({})",
                firewall_hint
            ))
        } else if is_esp
            && (diag_lower.contains("timed out waiting for packet header")
                || diag_lower.contains("failed to connect to esp"))
        {
            Some(
                "[ESP32 Bootloader Guide] Hold the BOOT/IO0 button while clicking Upload, then release when 'Connecting...' appears."
                    .to_string(),
            )
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ToolchainEngine;

    #[test]
    fn match_upload_diagnostic_for_os_emits_os_accurate_hints() {
        let lin_perm = ToolchainEngine::match_upload_diagnostic_for_os(
            "esp32:esp32:esp32",
            false,
            "/dev/ttyUSB0",
            "",
            "Permission denied",
            "linux",
        )
        .unwrap();
        assert!(lin_perm.contains("dialout") && lin_perm.contains("uucp"));

        let win_perm = ToolchainEngine::match_upload_diagnostic_for_os(
            "esp32:esp32:esp32",
            false,
            "COM10",
            "",
            "Permission denied",
            "windows",
        )
        .unwrap();
        assert!(win_perm.contains("Device Manager"));

        let win_ota = ToolchainEngine::match_upload_diagnostic_for_os(
            "esp32:esp32:esp32",
            true,
            "ota://192.168.1.50",
            "",
            "ERROR: No response from device",
            "windows",
        )
        .unwrap();
        assert!(win_ota.contains("Windows Defender Firewall"));
    }
}
