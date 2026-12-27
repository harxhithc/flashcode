pub mod locks;
pub mod port_io;
pub mod port_watch;
pub mod utf8;

pub use locks::{
    get_lock_dir, is_process_alive, lock_file_exclusive, port_to_lock_filename,
    port_to_takeover_filename, try_acquire_os_port_lock, unlock_file, write_lock_meta,
    PortLockGuard, PortLockManager, PortLockMeta, PortLockStatus, TakeoverRequest,
};
pub use port_io::{filter_macos_cu_ports, SerialDetector, SerialPortInfo};

pub use utf8::StreamingUtf8Decoder;
pub mod control;
pub mod reader_common;
pub mod session;
#[cfg(unix)]
pub mod unix_reader;
#[cfg(windows)]
pub mod win_serial;

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;

pub struct ActiveSerialSession {
    pub port: String,
    pub baud_rate: u32,
    pub window_label: Option<String>,
    #[cfg(unix)]
    pub native_fd: Option<libc::c_int>,
    #[cfg(windows)]
    pub native_fd: Option<isize>,
    #[cfg(not(any(unix, windows)))]
    pub native_fd: Option<i32>,
    pub shutdown_flag: Option<Arc<AtomicBool>>,
    pub closed_flag: Option<Arc<AtomicBool>>,
    pub reader_handle: Option<std::thread::JoinHandle<()>>,
    pub child: Option<Child>,
    pub stdin: Option<ChildStdin>,
    pub lock_guard: Option<PortLockGuard>,
}

impl Drop for ActiveSerialSession {
    fn drop(&mut self) {
        if let Some(flag) = self.shutdown_flag.take() {
            flag.store(true, Ordering::Relaxed);
        }
        #[cfg(unix)]
        if let Some(fd) = self.native_fd.take() {
            let should_close = self
                .closed_flag
                .take()
                .map(|c| !c.swap(true, Ordering::SeqCst))
                .unwrap_or(true);
            if should_close {
                unsafe {
                    libc::close(fd);
                }
            }
        }
        #[cfg(windows)]
        if let Some(handle) = self.native_fd.take() {
            let should_close = self
                .closed_flag
                .take()
                .map(|c| !c.swap(true, Ordering::SeqCst))
                .unwrap_or(true);
            if should_close {
                win_serial::close_com_handle(handle);
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
        }
        // Dropping `self.lock_guard` releases the fs4 lock and deletes the lockfile via RAII.
        let _ = self.lock_guard.take();
    }
}

#[derive(Debug, Clone)]
pub struct PausedSerialState {
    pub port: String,
    pub baud_rate: u32,
    pub window_label: Option<String>,
}

pub struct SerialMonitorManager {
    pub(super) sessions:
        Arc<Mutex<std::collections::HashMap<String, Arc<Mutex<ActiveSerialSession>>>>>,
    pub(super) uploading_ports: Arc<Mutex<std::collections::HashSet<String>>>,
    pub(super) paused_uploads: Arc<Mutex<std::collections::HashMap<String, PausedSerialState>>>,
    pub(super) op_lock: Arc<Mutex<()>>,
    snapshot_buffer: Arc<std::sync::Mutex<SerialSnapshotBuffer>>,
}

const SERIAL_SNAPSHOT_CAPACITY: usize = 500;
const SERIAL_SNAPSHOT_MAX_READ: usize = 100;
const SERIAL_SNAPSHOT_MAX_PARTIAL: usize = 4096;

#[derive(Debug)]
pub struct SerialSnapshotBuffer {
    capacity: usize,
    lines: std::collections::VecDeque<String>,
    partial: String,
}

impl SerialSnapshotBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            lines: std::collections::VecDeque::with_capacity(capacity.min(512)),
            partial: String::new(),
        }
    }

    pub fn push_chunk(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        let normalized = data.replace("\r\n", "\n").replace('\r', "\n");
        self.partial.push_str(&normalized);

        while let Some(idx) = self.partial.find('\n') {
            let line: String = self.partial.drain(..=idx).collect();
            let trimmed = line.trim_end_matches('\n').to_string();
            if self.lines.len() >= self.capacity {
                self.lines.pop_front();
            }
            self.lines.push_back(trimmed);
        }

        if self.partial.len() > SERIAL_SNAPSHOT_MAX_PARTIAL {
            let drain_to = self.partial.len() - SERIAL_SNAPSHOT_MAX_PARTIAL;
            // Ensure we drain on a char boundary
            let mut safe_idx = drain_to;
            while !self.partial.is_char_boundary(safe_idx) && safe_idx < self.partial.len() {
                safe_idx += 1;
            }
            self.partial.drain(..safe_idx);
        }
    }

    pub fn read_last(&self, requested_lines: usize) -> Vec<String> {
        if requested_lines == 0 {
            return Vec::new();
        }
        let limit = requested_lines.min(SERIAL_SNAPSHOT_MAX_READ);
        let has_partial = !self.partial.is_empty();
        let total = self.lines.len() + if has_partial { 1 } else { 0 };
        let skip = total.saturating_sub(limit);

        let mut out = Vec::with_capacity(limit.min(total));
        for line in self.lines.iter().skip(skip) {
            out.push(line.clone());
        }
        if has_partial && out.len() < limit {
            out.push(self.partial.clone());
        }
        out
    }
}

pub(super) fn emit_serial(app: &AppHandle, win_label: Option<&str>, event: &str, data: &str) {
    if event == "serial-output" {
        if let Some(state) = app.try_state::<crate::state::AppState>() {
            state.serial.record_snapshot_chunk(data);
        }
    }
    crate::engine::platform::emit_window_or_app(Some(app), win_label, event, data);
}

pub(super) fn emit_event<T: Serialize + Clone>(
    app: &AppHandle,
    win_label: Option<&str>,
    event: &str,
    data: T,
) {
    crate::engine::platform::emit_window_or_app(Some(app), win_label, event, data);
}

pub(super) fn emit_disconnect(app: &AppHandle, win_label: Option<&str>, port: &str) {
    crate::engine::platform::emit_window_or_app(Some(app), win_label, "serial-disconnected", port);
    port_watch::emit_ports_snapshot_now(app.clone());
}

impl SerialMonitorManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(std::collections::HashMap::new())),
            uploading_ports: Arc::new(Mutex::new(std::collections::HashSet::new())),
            paused_uploads: Arc::new(Mutex::new(std::collections::HashMap::new())),
            op_lock: Arc::new(Mutex::new(())),
            snapshot_buffer: Arc::new(std::sync::Mutex::new(SerialSnapshotBuffer::new(
                SERIAL_SNAPSHOT_CAPACITY,
            ))),
        }
    }

    pub fn record_snapshot_chunk(&self, data: &str) {
        if let Ok(mut guard) = self.snapshot_buffer.lock() {
            guard.push_chunk(data);
        }
    }

    pub fn read_snapshot(&self, lines: usize) -> Vec<String> {
        match self.snapshot_buffer.lock() {
            Ok(guard) => guard.read_last(lines),
            Err(_) => Vec::new(),
        }
    }

    pub async fn shutdown(&self) {
        self.stop(None, None).await;
    }

    pub async fn start(
        &self,
        port: String,
        baud_rate: u32,
        window_label: Option<String>,
        app: AppHandle,
    ) -> Result<(), crate::engine::error::AppError> {
        let _op = self.op_lock.lock().await;
        self.start_inner(port, baud_rate, window_label, app).await
    }

    pub async fn stop(&self, port: Option<&str>, window_label: Option<&str>) {
        let _op = self.op_lock.lock().await;
        let mut sessions = self.sessions.lock().await;
        if let Some(p) = port {
            if let Some(s_arc) = sessions.remove(p) {
                let mut s = s_arc.lock().await;
                Self::stop_session_internal(&mut s).await;
            }
        } else if let Some(lbl) = window_label {
            let mut ports_to_remove = Vec::new();
            for (p, s_arc) in sessions.iter() {
                let s = s_arc.lock().await;
                if s.window_label.as_deref() == Some(lbl) {
                    ports_to_remove.push(p.clone());
                }
            }
            for p in ports_to_remove {
                if let Some(s_arc) = sessions.remove(&p) {
                    let mut s = s_arc.lock().await;
                    Self::stop_session_internal(&mut s).await;
                }
            }
        } else {
            let all_arcs: Vec<_> = sessions.drain().map(|(_, v)| v).collect();
            for s_arc in all_arcs {
                let mut s = s_arc.lock().await;
                Self::stop_session_internal(&mut s).await;
            }
        }
    }

    pub async fn pause_for_upload(&self, port: &str, app: &AppHandle) -> bool {
        let _op = self.op_lock.lock().await;
        {
            let mut uploading = self.uploading_ports.lock().await;
            uploading.insert(port.to_string());
        }

        let mut stopped_state: Option<PausedSerialState> = None;
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(s_arc) = sessions.remove(port) {
                let mut s = s_arc.lock().await;
                let state = PausedSerialState {
                    port: port.to_string(),
                    baud_rate: s.baud_rate,
                    window_label: s.window_label.clone(),
                };
                Self::stop_session_internal(&mut s).await;
                stopped_state = Some(state);
            }
        }

        if let Some(state) = stopped_state {
            emit_event(
                app,
                state.window_label.as_deref(),
                "serial-paused",
                serde_json::json!({
                    "port": state.port,
                    "baud_rate": state.baud_rate,
                }),
            );
            emit_serial(
                app,
                state.window_label.as_deref(),
                "serial-output",
                &format!(
                    "\n[Serial Monitor] Paused on {} for firmware upload.\n",
                    port
                ),
            );
            {
                let mut paused = self.paused_uploads.lock().await;
                paused.insert(port.to_string(), state);
            }
            tokio::time::sleep(tokio::time::Duration::from_millis(200)).await;
            true
        } else {
            tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;
            false
        }
    }

    pub async fn resume_after_upload(&self, port: &str, app: &AppHandle) -> Result<(), String> {
        let _op = self.op_lock.lock().await;
        {
            let mut uploading = self.uploading_ports.lock().await;
            uploading.remove(port);
        }

        let paused_state = {
            let mut paused = self.paused_uploads.lock().await;
            paused.remove(port)
        };

        let Some(state) = paused_state else {
            return Ok(());
        };

        tokio::time::sleep(tokio::time::Duration::from_millis(350)).await;

        let retry_delays_ms = [0u64, 250, 500, 900];
        let mut last_err = String::new();

        for delay in retry_delays_ms {
            if delay > 0 {
                tokio::time::sleep(tokio::time::Duration::from_millis(delay)).await;
            }
            match self
                .start_inner(
                    state.port.clone(),
                    state.baud_rate,
                    state.window_label.clone(),
                    app.clone(),
                )
                .await
            {
                Ok(()) => {
                    emit_event(
                        app,
                        state.window_label.as_deref(),
                        "serial-resumed",
                        serde_json::json!({
                            "port": state.port,
                            "baud_rate": state.baud_rate,
                        }),
                    );
                    emit_serial(
                        app,
                        state.window_label.as_deref(),
                        "serial-output",
                        &format!(
                            "\n[Serial Monitor] Resumed on {} at {} baud.\n",
                            state.port, state.baud_rate
                        ),
                    );
                    return Ok(());
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }

        emit_event(
            app,
            state.window_label.as_deref(),
            "serial-resumed",
            serde_json::json!({
                "port": state.port,
                "baud_rate": state.baud_rate,
                "error": last_err,
            }),
        );
        emit_disconnect(app, state.window_label.as_deref(), &state.port);
        Err(format!(
            "Failed to resume serial monitor on {}: {}",
            state.port, last_err
        ))
    }
}

impl Default for SerialMonitorManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::SerialSnapshotBuffer;

    #[test]
    fn serial_snapshot_reassembles_chunks_and_caps_at_100() {
        let mut buf = SerialSnapshotBuffer::new(200);
        buf.push_chunk("booting");
        buf.push_chunk("...\r\nGuru Meditation Error\n");
        for i in 0..120 {
            buf.push_chunk(&format!("line-{}\n", i));
        }

        let last_5 = buf.read_last(5);
        assert_eq!(
            last_5,
            vec!["line-115", "line-116", "line-117", "line-118", "line-119"]
        );

        let capped = buf.read_last(250);
        assert_eq!(capped.len(), 100);
        assert_eq!(capped.first().map(String::as_str), Some("line-20"));
        assert_eq!(capped.last().map(String::as_str), Some("line-119"));
    }

    #[test]
    fn serial_snapshot_includes_trailing_partial_line() {
        let mut buf = SerialSnapshotBuffer::new(10);
        buf.push_chunk("alpha\nbeta");
        assert_eq!(buf.read_last(10), vec!["alpha", "beta"]);
        buf.push_chunk(" gamma\n");
        assert_eq!(buf.read_last(10), vec!["alpha", "beta gamma"]);
    }
}
