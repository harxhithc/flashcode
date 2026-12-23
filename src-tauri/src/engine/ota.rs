use crate::engine::secrets;
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

pub const ARDUINO_OTA_SERVICE_TYPE: &str = "_arduino._tcp.local.";
pub const OTA_DEVICE_TTL_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OtaDeviceInfo {
    pub id: String,
    pub hostname: String,
    pub ip_address: String,
    pub port: u16,
    pub board: Option<String>,
    pub auth_required: bool,
    pub tcp_check: bool,
    pub last_seen_epoch: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtaTarget {
    pub ip: IpAddr,
    pub port: Option<u16>,
}

pub fn is_ota_port(port: &str) -> bool {
    port.trim().to_ascii_lowercase().starts_with("ota://")
}

/// Validates that an OTA upload target does not use a `huge_app` / `No OTA` partition layout.
pub fn validate_ota_partition_scheme(port: &str, fqbn: &str) -> Result<(), String> {
    if !is_ota_port(port) {
        return Ok(());
    }
    let fqbn_lower = fqbn.to_ascii_lowercase();
    if fqbn_lower.contains("partitionscheme=huge_app")
        || fqbn_lower.contains("partitionscheme=no_ota")
        || fqbn_lower.contains("partitionscheme=noota_")
    {
        return Err(
            "[OTA Partition Error] Selected Partition Scheme ('huge_app' / 'No OTA') has NO OTA partition. Click 'Config' next to the board selector, switch Partition Scheme to 'Minimal SPIFFS (with OTA)' or 'Default 4MB', and flash once over USB to write the OTA partition table."
                .to_string(),
        );
    }
    Ok(())
}

/// Parses `ota://<ip>` or `ota://<ip>:<port>` (supports IPv4 and `[IPv6]`).
pub fn parse_ota_target(target: &str) -> Option<OtaTarget> {
    let trimmed = target.trim();
    let rest = trimmed.strip_prefix("ota://")?;
    let host_port = rest.trim_end_matches('/');
    if host_port.is_empty() {
        return None;
    }

    if let Some(bracketed) = host_port.strip_prefix('[') {
        let end_bracket = bracketed.find(']')?;
        let ip_str = &bracketed[..end_bracket];
        let ip: Ipv6Addr = ip_str.parse().ok()?;
        let after = &bracketed[end_bracket + 1..];
        let port = if let Some(p_str) = after.strip_prefix(':') {
            Some(p_str.parse::<u16>().ok()?)
        } else if after.is_empty() {
            None
        } else {
            return None;
        };
        return Some(OtaTarget {
            ip: IpAddr::V6(ip),
            port,
        });
    }

    if let Ok(ip) = host_port.parse::<IpAddr>() {
        return Some(OtaTarget { ip, port: None });
    }

    if let Some((ip_str, port_str)) = host_port.rsplit_once(':') {
        let ip: Ipv4Addr = ip_str.parse().ok()?;
        let port = port_str.parse::<u16>().ok()?;
        return Some(OtaTarget {
            ip: IpAddr::V4(ip),
            port: Some(port),
        });
    }

    None
}

/// Returns true for RFC1918 private IPv4, link-local, loopback, and private/link-local IPv6.
pub fn is_private_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return true;
            }
            let seg0 = v6.segments()[0];
            // Unique Local Address fc00::/7 or Link-Local fe80::/10
            (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

/// Enforces Enterprise Air-Gapped Subnet Policy for OTA targets.
pub fn validate_ota_target_policy(ip: IpAddr, air_gapped_mode: bool) -> Result<(), String> {
    if air_gapped_mode && !is_private_lan_ip(ip) {
        return Err(format!(
            "Air-Gapped Policy blocked OTA upload to non-private IP '{}'. Only RFC1918 LAN and link-local addresses are permitted.",
            ip
        ));
    }
    Ok(())
}

/// Extracts `(board, auth_required, tcp_check)` from mDNS TXT key/value pairs.
pub fn parse_txt_metadata(properties: &[(String, String)]) -> (Option<String>, bool, bool) {
    let mut board: Option<String> = None;
    let mut auth_required = false;
    let mut tcp_check = false;

    for (raw_k, raw_v) in properties {
        let k = raw_k.trim().to_ascii_lowercase();
        let v = raw_v.trim();
        match k.as_str() {
            "board" | "model" if !v.is_empty() => {
                board = Some(v.to_string());
            }
            "auth_upload" | "auth" | "auth_required" => {
                let lv = v.to_ascii_lowercase();
                if matches!(lv.as_str(), "yes" | "true" | "1") {
                    auth_required = true;
                }
            }
            "tcp_check" => {
                let lv = v.to_ascii_lowercase();
                if matches!(lv.as_str(), "yes" | "true" | "1") {
                    tcp_check = true;
                }
            }
            _ => {}
        }
    }

    (board, auth_required, tcp_check)
}

pub fn prune_stale_devices(
    devices: &mut HashMap<String, OtaDeviceInfo>,
    now_epoch: u64,
    ttl_secs: u64,
) {
    devices.retain(|_, dev| now_epoch.saturating_sub(dev.last_seen_epoch) <= ttl_secs);
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn ota_secret_key(device_key: &str) -> String {
    let sanitized: String = device_key
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("ota.{}", sanitized.trim_matches('.'))
}

pub fn set_ota_password(device_key: &str, password: &str) -> Result<(), String> {
    let key = ota_secret_key(device_key);
    secrets::set_api_key(key, password.to_string())
}

pub fn get_ota_password(device_key: &str) -> Result<Option<String>, String> {
    let key = ota_secret_key(device_key);
    secrets::get_api_key(key)
}

pub fn get_has_ota_password(device_key: &str) -> Result<bool, String> {
    Ok(get_ota_password(device_key)?.is_some())
}

pub struct OtaDiscoveryManager {
    devices: Arc<Mutex<HashMap<String, OtaDeviceInfo>>>,
    manual_devices: Arc<Mutex<HashMap<String, OtaDeviceInfo>>>,
    daemon: Arc<Mutex<Option<ServiceDaemon>>>,
}

impl OtaDiscoveryManager {
    pub fn new() -> Self {
        Self {
            devices: Arc::new(Mutex::new(HashMap::new())),
            manual_devices: Arc::new(Mutex::new(HashMap::new())),
            daemon: Arc::new(Mutex::new(None)),
        }
    }

    async fn ensure_browsing(&self, force_refresh: bool) -> Result<(), String> {
        let mut daemon_guard = self.daemon.lock().await;
        if let Some(existing) = daemon_guard.as_ref() {
            if force_refresh {
                let _ = existing.browse(ARDUINO_OTA_SERVICE_TYPE);
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            return Ok(());
        }
        // Defer mDNS daemon spawn and socket setup until the user explicitly opens/refreshes ports.
        if !force_refresh {
            return Ok(());
        }

        let daemon = ServiceDaemon::new()
            .map_err(|e| format!("Failed to initialize mDNS discovery daemon: {}", e))?;
        let receiver = daemon
            .browse(ARDUINO_OTA_SERVICE_TYPE)
            .map_err(|e| format!("Failed to browse mDNS {}: {}", ARDUINO_OTA_SERVICE_TYPE, e))?;

        let devices = Arc::clone(&self.devices);
        *daemon_guard = Some(daemon);
        drop(daemon_guard);

        tokio::spawn(async move {
            loop {
                match receiver.recv_async().await {
                    Ok(ServiceEvent::ServiceResolved(info)) => {
                        let ip_opt = info
                            .get_addresses()
                            .iter()
                            .find(|ip| ip.is_ipv4())
                            .or_else(|| info.get_addresses().iter().next())
                            .copied();

                        if let Some(ip) = ip_opt {
                            let port = info.get_port();
                            let raw_host = info.get_hostname().trim_end_matches('.');
                            let instance_name = info
                                .get_fullname()
                                .split('.')
                                .next()
                                .unwrap_or(raw_host)
                                .to_string();
                            let hostname = if !instance_name.is_empty() {
                                instance_name
                            } else {
                                raw_host.to_string()
                            };

                            let props: Vec<(String, String)> = info
                                .get_properties()
                                .iter()
                                .map(|p| (p.key().to_string(), p.val_str().to_string()))
                                .collect();
                            let (board, auth_required, tcp_check) = parse_txt_metadata(&props);
                            let id = format!("ota://{}:{}", ip, port);
                            let entry = OtaDeviceInfo {
                                id: id.clone(),
                                hostname,
                                ip_address: ip.to_string(),
                                port,
                                board,
                                auth_required,
                                tcp_check,
                                last_seen_epoch: now_epoch_secs(),
                            };

                            let mut map = devices.lock().await;
                            map.insert(id, entry);
                        }
                    }
                    Ok(ServiceEvent::ServiceRemoved(_, fullname)) => {
                        let instance = fullname.split('.').next().unwrap_or("");
                        if !instance.is_empty() {
                            let mut map = devices.lock().await;
                            map.retain(|_, dev| dev.hostname != instance);
                        }
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        });
        tokio::time::sleep(Duration::from_millis(250)).await;

        Ok(())
    }

    pub async fn add_manual_device(
        &self,
        ip_str: &str,
        port: Option<u16>,
        hostname: Option<&str>,
    ) -> Result<OtaDeviceInfo, String> {
        let trimmed = ip_str.trim();
        let ip: IpAddr = trimmed.parse().map_err(|_| {
            format!(
                "Invalid IP address '{}'. Enter an IPv4 or IPv6 address (e.g. 192.168.1.50).",
                trimmed
            )
        })?;

        let current_policy = crate::engine::http::load_policy_async().await;
        validate_ota_target_policy(ip, current_policy.air_gapped_mode)?;

        let ota_port = port.unwrap_or(3232);
        let id = format!("ota://{}:{}", ip, ota_port);
        let label = hostname
            .map(|h| h.trim())
            .filter(|h| !h.is_empty())
            .map(|h| h.to_string())
            .unwrap_or_else(|| ip.to_string());

        let entry = OtaDeviceInfo {
            id: id.clone(),
            hostname: label,
            ip_address: ip.to_string(),
            port: ota_port,
            board: Some("Manual OTA".to_string()),
            auth_required: false,
            tcp_check: false,
            last_seen_epoch: now_epoch_secs(),
        };

        let mut manual = self.manual_devices.lock().await;
        manual.insert(id, entry.clone());
        Ok(entry)
    }

    pub async fn discover_devices(
        &self,
        force_refresh: bool,
    ) -> Result<Vec<OtaDeviceInfo>, String> {
        self.ensure_browsing(force_refresh).await?;

        let current_policy = crate::engine::http::load_policy_async().await;
        let now = now_epoch_secs();
        let mut map = self.devices.lock().await;
        prune_stale_devices(&mut map, now, OTA_DEVICE_TTL_SECS);

        let mut merged: HashMap<String, OtaDeviceInfo> = HashMap::new();
        {
            let manual = self.manual_devices.lock().await;
            for (k, v) in manual.iter() {
                merged.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in map.iter() {
            merged.insert(k.clone(), v.clone());
        }

        let mut list: Vec<OtaDeviceInfo> = merged
            .into_values()
            .filter(|dev| {
                if let Ok(ip) = dev.ip_address.parse::<IpAddr>() {
                    validate_ota_target_policy(ip, current_policy.air_gapped_mode).is_ok()
                } else {
                    false
                }
            })
            .collect();

        list.sort_by(|a, b| {
            a.hostname
                .cmp(&b.hostname)
                .then_with(|| a.ip_address.cmp(&b.ip_address))
        });
        Ok(list)
    }

    pub async fn shutdown(&self) {
        let daemon = self.daemon.lock().await.take();
        if let Some(d) = daemon {
            let _ = tokio::task::spawn_blocking(move || d.shutdown()).await;
        }
    }
}

impl Default for OtaDiscoveryManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mdns_txt_metadata_accurately() {
        let props = vec![
            ("board".to_string(), "esp32".to_string()),
            ("auth_upload".to_string(), "yes".to_string()),
            ("tcp_check".to_string(), "yes".to_string()),
        ];
        let (board, auth, tcp) = parse_txt_metadata(&props);
        assert_eq!(board.as_deref(), Some("esp32"));
        assert!(auth);
        assert!(tcp);

        let props_no_auth = vec![
            ("model".to_string(), "ESP8266".to_string()),
            ("auth_upload".to_string(), "no".to_string()),
        ];
        let (board2, auth2, tcp2) = parse_txt_metadata(&props_no_auth);
        assert_eq!(board2.as_deref(), Some("ESP8266"));
        assert!(!auth2);
        assert!(!tcp2);
    }

    #[test]
    fn prunes_stale_ota_devices_after_ttl() {
        let mut map = HashMap::new();
        map.insert(
            "ota://192.168.1.50:3232".to_string(),
            OtaDeviceInfo {
                id: "ota://192.168.1.50:3232".to_string(),
                hostname: "esp32-stale".to_string(),
                ip_address: "192.168.1.50".to_string(),
                port: 3232,
                board: Some("esp32".to_string()),
                auth_required: false,
                tcp_check: true,
                last_seen_epoch: 100,
            },
        );
        map.insert(
            "ota://192.168.1.51:3232".to_string(),
            OtaDeviceInfo {
                id: "ota://192.168.1.51:3232".to_string(),
                hostname: "esp32-fresh".to_string(),
                ip_address: "192.168.1.51".to_string(),
                port: 3232,
                board: Some("esp32".to_string()),
                auth_required: true,
                tcp_check: true,
                last_seen_epoch: 125,
            },
        );

        prune_stale_devices(&mut map, 135, 30);
        assert_eq!(map.len(), 1);
        assert!(map.contains_key("ota://192.168.1.51:3232"));
    }

    #[test]
    fn parses_ota_targets_and_rejects_invalid_strings() {
        let t1 = parse_ota_target("ota://192.168.1.42:3232").unwrap();
        assert_eq!(t1.ip, "192.168.1.42".parse::<IpAddr>().unwrap());
        assert_eq!(t1.port, Some(3232));

        let t2 = parse_ota_target("ota://10.0.0.15").unwrap();
        assert_eq!(t2.ip, "10.0.0.15".parse::<IpAddr>().unwrap());
        assert_eq!(t2.port, None);

        let t3 = parse_ota_target("ota://[fe80::1]:8266").unwrap();
        assert_eq!(t3.ip, "fe80::1".parse::<IpAddr>().unwrap());
        assert_eq!(t3.port, Some(8266));

        assert!(parse_ota_target("/dev/ttyUSB0").is_none());
        assert!(parse_ota_target("COM3").is_none());
    }

    #[test]
    fn enforces_air_gapped_rfc1918_subnet_policy() {
        assert!(validate_ota_target_policy("192.168.1.10".parse().unwrap(), true).is_ok());
        assert!(validate_ota_target_policy("10.10.0.5".parse().unwrap(), true).is_ok());
        assert!(validate_ota_target_policy("172.16.4.2".parse().unwrap(), true).is_ok());
        assert!(validate_ota_target_policy("169.254.1.2".parse().unwrap(), true).is_ok());
        assert!(validate_ota_target_policy("8.8.8.8".parse().unwrap(), true).is_err());
        assert!(validate_ota_target_policy("8.8.8.8".parse().unwrap(), false).is_ok());
    }

    #[tokio::test]
    async fn discover_devices_without_force_refresh_skips_mdns_daemon_spawn() {
        let mgr = OtaDiscoveryManager::new();
        let devices = mgr.discover_devices(false).await.unwrap();
        assert!(devices.is_empty());
        assert!(mgr.daemon.lock().await.is_none());
    }
}
