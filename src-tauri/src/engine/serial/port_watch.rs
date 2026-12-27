use super::port_io::{SerialDetector, SerialPortInfo};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

pub(crate) const PORT_WATCH_INTERVAL: Duration = Duration::from_millis(500);
pub(crate) const SERIAL_PORTS_UPDATED_EVENT: &str = "serial-ports-updated";

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct PortSnapshotKey {
    pub(crate) port_name: String,
    pub(crate) description: String,
    pub(crate) vendor_id: Option<String>,
    pub(crate) product_id: Option<String>,
    pub(crate) manufacturer: Option<String>,
}

pub(crate) fn port_snapshot_key(ports: &[SerialPortInfo]) -> Vec<PortSnapshotKey> {
    let mut keys: Vec<PortSnapshotKey> = ports
        .iter()
        .map(|p| PortSnapshotKey {
            port_name: p.port_name.clone(),
            description: p.description.clone(),
            vendor_id: p.vendor_id.clone(),
            product_id: p.product_id.clone(),
            manufacturer: p.manufacturer.clone(),
        })
        .collect();
    keys.sort();
    keys
}

pub(crate) fn should_emit_port_update(
    prev: &Option<Vec<PortSnapshotKey>>,
    next: &[PortSnapshotKey],
) -> bool {
    match prev {
        Some(existing) => existing.as_slice() != next,
        None => false,
    }
}

pub(crate) fn emit_ports_snapshot_now(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Ok(ports) = tokio::task::spawn_blocking(SerialDetector::list_ports).await {
            let _ = app.emit(SERIAL_PORTS_UPDATED_EVENT, &ports);
        }
    });
}

/// Watches OS USB/serial port enumeration read-only (never opening device handles)
/// and broadcasts `serial-ports-updated` whenever devices are attached, removed, or changed.
pub fn spawn_port_watcher(app: AppHandle, mut shutdown_rx: watch::Receiver<bool>) {
    tauri::async_runtime::spawn(async move {
        let mut prev_key: Option<Vec<PortSnapshotKey>> = None;
        let mut interval = tokio::time::interval(PORT_WATCH_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        return;
                    }
                }
                _ = interval.tick() => {
                    if *shutdown_rx.borrow() {
                        return;
                    }
                    let Ok(ports) = tokio::task::spawn_blocking(SerialDetector::list_ports).await else {
                        continue;
                    };
                    let next_key = port_snapshot_key(&ports);
                    if should_emit_port_update(&prev_key, &next_key) {
                        let _ = app.emit(SERIAL_PORTS_UPDATED_EVENT, &ports);
                    }
                    prev_key = Some(next_key);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn port(name: &str, desc: &str) -> SerialPortInfo {
        SerialPortInfo {
            port_name: name.to_string(),
            description: desc.to_string(),
            vendor_id: Some("10C4".to_string()),
            product_id: Some("EA60".to_string()),
            manufacturer: Some("Silicon Labs".to_string()),
        }
    }

    #[test]
    fn snapshot_key_is_order_independent_and_detects_attach_remove_and_metadata_changes() {
        let p0 = port("/dev/ttyUSB0", "CP2102");
        let p1 = port("/dev/ttyACM0", "Uno");

        let k_ab = port_snapshot_key(&[p0.clone(), p1.clone()]);
        let k_ba = port_snapshot_key(&[p1.clone(), p0.clone()]);
        assert_eq!(k_ab, k_ba);

        let mut prev: Option<Vec<PortSnapshotKey>> = None;
        assert!(!should_emit_port_update(&prev, &k_ab));
        prev = Some(k_ab.clone());
        assert!(!should_emit_port_update(&prev, &k_ba));

        // Unplug p0
        let k_only_1 = port_snapshot_key(std::slice::from_ref(&p1));
        assert!(should_emit_port_update(&prev, &k_only_1));

        // Re-plug p0 with changed description
        let k_changed = port_snapshot_key(&[port("/dev/ttyUSB0", "CH340"), p1]);
        assert!(should_emit_port_update(&prev, &k_changed));

        // Empty list after unplugging last device
        assert!(should_emit_port_update(&prev, &[]));
    }
}
