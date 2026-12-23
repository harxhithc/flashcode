#[cfg(unix)]
use super::port_io::set_unix_modem_line;
#[cfg(windows)]
use super::win_serial::{
    close_com_handle, open_com_port, reset_win_handle, set_win_dtr, set_win_rts, write_com_port,
};
use super::{
    emit_disconnect, emit_event, emit_serial, get_lock_dir, is_process_alive, lock_file_exclusive,
    port_to_lock_filename, port_to_takeover_filename, unlock_file, PortLockStatus,
    SerialMonitorManager, TakeoverRequest,
};
#[cfg(unix)]
use std::ffi::CString;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;

#[cfg(unix)]
type NativeSerialFd = libc::c_int;
#[cfg(windows)]
type NativeSerialFd = isize;

impl SerialMonitorManager {
    #[cfg(unix)]
    async unsafe fn pulse_unix_reset_fd(fd: libc::c_int) -> bool {
        let mut status: libc::c_int = 0;
        if libc::ioctl(fd, libc::TIOCMGET, &mut status) != 0 {
            return false;
        }
        status |= libc::TIOCM_RTS | libc::TIOCM_DTR;
        let _ = libc::ioctl(fd, libc::TIOCMSET, &status);
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        status &= !libc::TIOCM_DTR;
        let _ = libc::ioctl(fd, libc::TIOCMSET, &status);
        tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;
        status &= !libc::TIOCM_RTS;
        let _ = libc::ioctl(fd, libc::TIOCMSET, &status);
        true
    }

    #[cfg(any(unix, windows))]
    async fn lookup_native_fd(
        &self,
        port: Option<&str>,
        window_label: Option<&str>,
    ) -> (Option<NativeSerialFd>, Option<String>) {
        let mut target_fd = None;
        let mut resolved_port = port.map(|s| s.to_string());
        let sessions = self.sessions.lock().await;
        if let Some(p) = port {
            if let Some(s_arc) = sessions.get(p) {
                let s = s_arc.lock().await;
                target_fd = s.native_fd;
            }
        } else if let Some(lbl) = window_label {
            for (p, s_arc) in sessions.iter() {
                let s = s_arc.lock().await;
                if s.window_label.as_deref() == Some(lbl) {
                    target_fd = s.native_fd;
                    resolved_port = Some(p.clone());
                    break;
                }
            }
        }
        (target_fd, resolved_port)
    }

    pub async fn reset_board(
        &self,
        port: Option<&str>,
        window_label: Option<&str>,
    ) -> Result<(), String> {
        #[cfg(unix)]
        {
            let (target_fd, resolved_port) = self.lookup_native_fd(port, window_label).await;

            if let Some(fd) = target_fd {
                if unsafe { Self::pulse_unix_reset_fd(fd).await } {
                    return Ok(());
                }
                return Err("Failed to query modem control lines via ioctl".to_string());
            }

            if let Some(p) = resolved_port {
                let c_port = CString::new(p).map_err(|e| format!("Invalid port path: {}", e))?;
                let temp_fd = unsafe {
                    libc::open(
                        c_port.as_ptr(),
                        libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK,
                    )
                };
                if temp_fd >= 0 {
                    unsafe {
                        let _ = Self::pulse_unix_reset_fd(temp_fd).await;
                        libc::close(temp_fd);
                    }
                    return Ok(());
                }
                return Err("Failed to open port for hardware reset".to_string());
            }

            Err("No active port to reset".to_string())
        }
        #[cfg(windows)]
        {
            let (target_handle, resolved_port) = self.lookup_native_fd(port, window_label).await;

            if let Some(handle) = target_handle {
                return reset_win_handle(handle).await;
            }

            if let Some(p) = resolved_port {
                let handle = open_com_port(&p, 115200)?;
                let res = reset_win_handle(handle).await;
                close_com_handle(handle);
                return res;
            }

            Err("No active port to reset".to_string())
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = (port, window_label);
            Ok(())
        }
    }

    pub async fn write(
        &self,
        data: &str,
        port: Option<&str>,
        window_label: Option<&str>,
    ) -> Result<(), String> {
        let target_arc = {
            let sessions = self.sessions.lock().await;
            if let Some(p) = port {
                sessions.get(p).cloned()
            } else if let Some(lbl) = window_label {
                let mut found = None;
                for s_arc in sessions.values() {
                    let s = s_arc.lock().await;
                    if s.window_label.as_deref() == Some(lbl) {
                        found = Some(Arc::clone(s_arc));
                        break;
                    }
                }
                found
            } else {
                sessions.values().next().cloned()
            }
        };

        if let Some(s_arc) = target_arc {
            let mut sess = s_arc.lock().await;
            #[cfg(unix)]
            if let Some(fd) = sess.native_fd {
                let bytes = data.as_bytes();
                let mut total_written = 0;
                while total_written < bytes.len() {
                    let written = unsafe {
                        libc::write(
                            fd,
                            bytes[total_written..].as_ptr() as *const libc::c_void,
                            bytes.len() - total_written,
                        )
                    };
                    if written >= 0 {
                        total_written += written as usize;
                    } else {
                        let err = std::io::Error::last_os_error();
                        if err.raw_os_error() == Some(libc::EINTR) {
                            continue;
                        }
                        return Err(format!("Failed to write serial data: {}", err));
                    }
                }
                unsafe {
                    libc::tcdrain(fd);
                }
                return Ok(());
            }

            #[cfg(windows)]
            if let Some(handle) = sess.native_fd {
                return write_com_port(handle, data.as_bytes());
            }

            if let Some(stdin) = sess.stdin.as_mut() {
                stdin
                    .write_all(data.as_bytes())
                    .await
                    .map_err(|e| format!("Failed to write serial data: {}", e))?;
                stdin
                    .flush()
                    .await
                    .map_err(|e| format!("Failed to flush serial data: {}", e))?;
                Ok(())
            } else {
                Err("Serial monitor input stream is closed.".to_string())
            }
        } else {
            Err("No active serial monitor to write to.".to_string())
        }
    }

    pub async fn get_locked_ports(&self) -> Vec<PortLockStatus> {
        let mut list = Vec::new();
        let my_pid = std::process::id();

        {
            let sessions = self.sessions.lock().await;
            for (port, s_arc) in sessions.iter() {
                let s = s_arc.lock().await;
                list.push(PortLockStatus {
                    port_name: port.clone(),
                    is_locked: true,
                    owner_window: s.window_label.clone(),
                    owner_title: None,
                    owner_pid: Some(my_pid),
                    is_external_process: false,
                });
            }
        }

        let lock_dir = get_lock_dir();
        if let Ok(entries) = std::fs::read_dir(&lock_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("lock") {
                    if let Some(meta) = super::locks::read_lock_meta(&path) {
                        if meta.pid != my_pid {
                            if let Ok(f) = std::fs::OpenOptions::new()
                                .read(true)
                                .write(true)
                                .open(&path)
                            {
                                if lock_file_exclusive(&f) {
                                    unlock_file(&f);
                                    drop(f);
                                    let _ = std::fs::remove_file(&path);
                                    let _ = std::fs::remove_file(super::locks::meta_path_for_lock(
                                        &path,
                                    ));
                                } else if !list.iter().any(|p| p.port_name == meta.port_name) {
                                    list.push(PortLockStatus {
                                        port_name: meta.port_name,
                                        is_locked: true,
                                        owner_window: meta.window_label,
                                        owner_title: None,
                                        owner_pid: Some(meta.pid),
                                        is_external_process: true,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        list
    }

    pub async fn transfer_port_lock(
        &self,
        port: &str,
        new_owner: &str,
        app: &AppHandle,
    ) -> Result<(), String> {
        let _op = self.op_lock.lock().await;

        {
            let sessions = self.sessions.lock().await;
            if let Some(s_arc) = sessions.get(port) {
                let mut s = s_arc.lock().await;
                let old_owner = s.window_label.clone();
                s.window_label = Some(new_owner.to_string());

                if let Some(ref guard) = s.lock_guard {
                    guard.update_meta(port, Some(new_owner));
                }

                if let Some(old_win) = old_owner {
                    emit_event(
                        app,
                        Some(&old_win),
                        "port-taken-over",
                        serde_json::json!({
                            "port": port,
                            "new_owner": new_owner,
                            "reason": "transferred"
                        }),
                    );
                    emit_disconnect(app, Some(&old_win), port);
                    emit_serial(
                        app,
                        Some(&old_win),
                        "serial-output",
                        &format!(
                            "\n[Serial Monitor] Port {} was transferred to window '{}'.\n",
                            port, new_owner
                        ),
                    );
                }

                emit_serial(
                    app,
                    Some(new_owner),
                    "serial-output",
                    &format!(
                        "\n[Serial Monitor] Connected to port {} (transferred to this window).\n",
                        port
                    ),
                );
                return Ok(());
            }
        }

        let lock_path = get_lock_dir().join(port_to_lock_filename(port));
        if lock_path.exists() {
            if let Some(meta) = super::locks::read_lock_meta(&lock_path) {
                if !is_process_alive(meta.pid) {
                    let _ = std::fs::remove_file(&lock_path);
                    let _ = std::fs::remove_file(super::locks::meta_path_for_lock(&lock_path));
                } else {
                    let takeover_path = get_lock_dir().join(port_to_takeover_filename(port));
                    let takeover_req = TakeoverRequest {
                        requested_by_pid: std::process::id(),
                        requested_by_window: new_owner.to_string(),
                        timestamp: std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs(),
                    };
                    if let Ok(json_str) = serde_json::to_string(&takeover_req) {
                        let _ = std::fs::write(&takeover_path, json_str);
                    }

                    let start_wait = std::time::Instant::now();
                    while start_wait.elapsed() < std::time::Duration::from_millis(600) {
                        tokio::time::sleep(tokio::time::Duration::from_millis(40)).await;
                        if let Ok(f) = std::fs::OpenOptions::new()
                            .read(true)
                            .write(true)
                            .open(&lock_path)
                        {
                            if lock_file_exclusive(&f) {
                                unlock_file(&f);
                                let _ = std::fs::remove_file(&takeover_path);
                                drop(f);
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                }
            }
        }

        self.start_inner(
            port.to_string(),
            115200,
            Some(new_owner.to_string()),
            app.clone(),
        )
        .await
        .map_err(|e| e.to_string())?;
        emit_serial(
            app,
            Some(new_owner),
            "serial-output",
            &format!("\n[Serial Monitor] Successfully acquired port {}.\n", port),
        );
        Ok(())
    }

    async fn set_modem_line(&self, port_name: &str, dtr: bool, level: bool) -> Result<(), String> {
        #[cfg(any(unix, windows))]
        {
            let (native_fd, _) = self.lookup_native_fd(Some(port_name), None).await;
            let Some(fd) = native_fd else {
                return Err(format!(
                    "Serial port '{}' is not open in Serial Monitor.",
                    port_name
                ));
            };
            #[cfg(unix)]
            {
                let line = if dtr {
                    libc::TIOCM_DTR
                } else {
                    libc::TIOCM_RTS
                };
                unsafe { set_unix_modem_line(fd, line, level) }
            }
            #[cfg(windows)]
            {
                if dtr {
                    set_win_dtr(fd, level)
                } else {
                    set_win_rts(fd, level)
                }
            }
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = (port_name, dtr, level);
            Ok(())
        }
    }

    pub async fn set_dtr(&self, port_name: &str, level: bool) -> Result<(), String> {
        self.set_modem_line(port_name, true, level).await
    }

    pub async fn set_rts(&self, port_name: &str, level: bool) -> Result<(), String> {
        self.set_modem_line(port_name, false, level).await
    }

    pub async fn pulse_board_reset(
        &self,
        port_name: &str,
        method: Option<String>,
    ) -> Result<(), String> {
        let mode = method
            .unwrap_or_else(|| "dtr".to_string())
            .to_ascii_lowercase();
        let is_open = {
            let sessions = self.sessions.lock().await;
            sessions.contains_key(port_name)
        };

        if !is_open {
            return self.reset_board(Some(port_name), None).await;
        }

        match mode.as_str() {
            "esp32" => {
                self.set_dtr(port_name, false).await?;
                self.set_rts(port_name, true).await?;
                tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
                self.set_rts(port_name, false).await?;
            }
            "rts" => {
                self.set_rts(port_name, true).await?;
                tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
                self.set_rts(port_name, false).await?;
            }
            _ => {
                self.set_dtr(port_name, false).await?;
                tokio::time::sleep(tokio::time::Duration::from_millis(120)).await;
                self.set_dtr(port_name, true).await?;
            }
        }
        Ok(())
    }
}
