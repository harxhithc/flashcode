#[cfg(unix)]
use super::port_io::{configure_termios, set_termios_baud_only};
use super::reader_common::flush_batches;
#[cfg(unix)]
use super::unix_reader::{spawn_unix_reader, UnixReaderConfig};
#[cfg(windows)]
use super::win_serial::{
    close_com_handle, open_com_port, set_com_baud_only, spawn_win_reader, WinReaderConfig,
};
use super::{
    emit_disconnect, emit_serial, try_acquire_os_port_lock, ActiveSerialSession,
    SerialMonitorManager, StreamingUtf8Decoder,
};
use crate::engine::error::AppError;
#[cfg(unix)]
use std::ffi::CString;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::Mutex;

impl SerialMonitorManager {
    pub(super) async fn stop_session_internal(sess: &mut ActiveSerialSession) {
        sess.stdin = None;
        if let Some(flag) = sess.shutdown_flag.take() {
            flag.store(true, Ordering::SeqCst);
        }

        #[cfg(windows)]
        if let Some(handle) = sess.native_fd {
            // Unblock any synchronous ReadFile in the reader thread before joining.
            unsafe {
                windows_sys::Win32::System::IO::CancelIoEx(
                    handle as windows_sys::Win32::Foundation::HANDLE,
                    std::ptr::null_mut(),
                );
            }
        }

        let reader_joined = if let Some(handle) = sess.reader_handle.take() {
            tokio::time::timeout(
                std::time::Duration::from_secs(2),
                tokio::task::spawn_blocking(move || {
                    let _ = handle.join();
                }),
            )
            .await
            .is_ok()
        } else {
            true
        };

        // Only close the OS handle from the caller if no reader thread was running or it has
        // cleanly exited, preventing use-after-close if the OS reassigns the fd/HANDLE.
        if reader_joined {
            #[cfg(unix)]
            if let Some(closed) = sess.closed_flag.take() {
                if let Some(fd) = sess.native_fd.take() {
                    if !closed.swap(true, Ordering::SeqCst) {
                        unsafe {
                            libc::close(fd);
                        }
                    }
                }
            } else if let Some(fd) = sess.native_fd.take() {
                unsafe {
                    libc::close(fd);
                }
            }
            #[cfg(windows)]
            if let Some(closed) = sess.closed_flag.take() {
                if let Some(handle) = sess.native_fd.take() {
                    if !closed.swap(true, Ordering::SeqCst) {
                        close_com_handle(handle);
                    }
                }
            } else if let Some(handle) = sess.native_fd.take() {
                close_com_handle(handle);
            }
        } else {
            // Reader thread owns closing `native_fd` when it exits via `closed_flag`.
            let _ = sess.closed_flag.take();
            let _ = sess.native_fd.take();
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = sess.native_fd.take();
        }

        if let Some(mut child) = sess.child.take() {
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
            }
            #[cfg(windows)]
            if let Some(pid) = child.id() {
                let _ = tokio::task::spawn_blocking(move || {
                    crate::engine::platform::kill_process_tree_win(pid)
                })
                .await;
            }
            let _ = child.kill().await;
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), child.wait()).await;
        }

        let _ = sess.lock_guard.take();
    }

    pub(super) async fn start_inner(
        &self,
        port: String,
        baud_rate: u32,
        window_label: Option<String>,
        app: AppHandle,
    ) -> Result<(), AppError> {
        {
            let uploading = self.uploading_ports.lock().await;
            if uploading.contains(&port) {
                return Err(AppError::PortLocked(format!("PORT_UPLOADING:{}", port)));
            }
        }
        #[cfg(any(unix, windows))]
        let rt_handle = tokio::runtime::Handle::current();

        {
            let sessions = self.sessions.lock().await;
            if let Some(sess_arc) = sessions.get(&port) {
                #[cfg(any(unix, windows))]
                let mut sess = sess_arc.lock().await;
                #[cfg(not(any(unix, windows)))]
                let sess = sess_arc.lock().await;
                if sess.window_label == window_label {
                    #[cfg(unix)]
                    if let Some(fd) = sess.native_fd {
                        if let Ok(()) = set_termios_baud_only(fd, baud_rate) {
                            sess.baud_rate = baud_rate;
                            emit_serial(
                                &app,
                                window_label.as_deref(),
                                "serial-output",
                                &format!(
                                    "\n[Serial Monitor] Baud rate switched to {} bps.\n",
                                    baud_rate
                                ),
                            );
                            return Ok(());
                        }
                    }
                    #[cfg(windows)]
                    if let Some(handle) = sess.native_fd {
                        if let Ok(()) = set_com_baud_only(handle, baud_rate) {
                            sess.baud_rate = baud_rate;
                            emit_serial(
                                &app,
                                window_label.as_deref(),
                                "serial-output",
                                &format!(
                                    "\n[Serial Monitor] Baud rate switched to {} bps.\n",
                                    baud_rate
                                ),
                            );
                            return Ok(());
                        }
                    }
                } else {
                    let owner = sess
                        .window_label
                        .clone()
                        .unwrap_or_else(|| "another window".to_string());
                    return Err(AppError::PortLocked(format!("PORT_LOCKED:{}", owner)));
                }
            }
        }

        let os_lock_guard = match try_acquire_os_port_lock(&port, window_label.as_deref()) {
            Ok(g) => g,
            Err((_, owner_desc)) => {
                let owner = owner_desc.unwrap_or_else(|| "another FlashCode process".to_string());
                return Err(AppError::PortLocked(format!("PORT_LOCKED:{}", owner)));
            }
        };

        if let Some(ref current_win) = window_label {
            let mut sessions = self.sessions.lock().await;
            let mut old_ports = Vec::new();
            for (p, s_arc) in sessions.iter() {
                let s = s_arc.lock().await;
                if s.window_label.as_deref() == Some(current_win.as_str()) && p != &port {
                    old_ports.push(p.clone());
                }
            }
            for p in old_ports {
                if let Some(old_sess_arc) = sessions.remove(&p) {
                    let mut old_sess = old_sess_arc.lock().await;
                    Self::stop_session_internal(&mut old_sess).await;
                }
            }
        }

        {
            let mut sessions = self.sessions.lock().await;
            if let Some(old_sess_arc) = sessions.remove(&port) {
                let mut old_sess = old_sess_arc.lock().await;
                Self::stop_session_internal(&mut old_sess).await;
            }
        }

        #[cfg(unix)]
        {
            let c_port = CString::new(port.clone())
                .map_err(|e| AppError::InvalidInput(format!("Invalid port path: {}", e)))?;

            // Open non-blocking first to avoid stalling on carrier-detect lines
            let raw_fd = unsafe {
                libc::open(
                    c_port.as_ptr(),
                    libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK,
                )
            };

            if raw_fd >= 0 {
                unsafe {
                    let flags = libc::fcntl(raw_fd, libc::F_GETFL, 0);
                    if flags >= 0 {
                        libc::fcntl(raw_fd, libc::F_SETFL, flags & !libc::O_NONBLOCK);
                    }
                }

                if let Ok(()) = configure_termios(raw_fd, baud_rate) {
                    let shutdown_flag = Arc::new(AtomicBool::new(false));
                    let closed_flag = Arc::new(AtomicBool::new(false));

                    let session = Arc::new(Mutex::new(ActiveSerialSession {
                        port: port.clone(),
                        baud_rate,
                        window_label: window_label.clone(),
                        native_fd: Some(raw_fd),
                        shutdown_flag: Some(Arc::clone(&shutdown_flag)),
                        closed_flag: Some(Arc::clone(&closed_flag)),
                        reader_handle: None,
                        child: None,
                        stdin: None,
                        lock_guard: Some(os_lock_guard),
                    }));

                    {
                        let mut sessions = self.sessions.lock().await;
                        sessions.insert(port.clone(), Arc::clone(&session));
                    }

                    let reader_handle = spawn_unix_reader(UnixReaderConfig {
                        raw_fd,
                        port_name: port.clone(),
                        win_label: window_label.clone(),
                        app: app.clone(),
                        sessions: Arc::clone(&self.sessions),
                        shutdown_flag: Arc::clone(&shutdown_flag),
                        closed_flag: Arc::clone(&closed_flag),
                        rt_handle,
                    });

                    {
                        let mut sess_guard = session.lock().await;
                        sess_guard.reader_handle = Some(reader_handle);
                    }

                    return Ok(());
                } else {
                    unsafe {
                        libc::close(raw_fd);
                    }
                }
            }
        }

        #[cfg(windows)]
        {
            if let Ok(raw_handle) = open_com_port(&port, baud_rate) {
                let shutdown_flag = Arc::new(AtomicBool::new(false));
                let closed_flag = Arc::new(AtomicBool::new(false));

                let session = Arc::new(Mutex::new(ActiveSerialSession {
                    port: port.clone(),
                    baud_rate,
                    window_label: window_label.clone(),
                    native_fd: Some(raw_handle),
                    shutdown_flag: Some(Arc::clone(&shutdown_flag)),
                    closed_flag: Some(Arc::clone(&closed_flag)),
                    reader_handle: None,
                    child: None,
                    stdin: None,
                    lock_guard: Some(os_lock_guard),
                }));

                {
                    let mut sessions = self.sessions.lock().await;
                    sessions.insert(port.clone(), Arc::clone(&session));
                }

                let reader_handle = spawn_win_reader(WinReaderConfig {
                    raw_handle,
                    port_name: port.clone(),
                    win_label: window_label.clone(),
                    app: app.clone(),
                    sessions: Arc::clone(&self.sessions),
                    shutdown_flag: Arc::clone(&shutdown_flag),
                    closed_flag: Arc::clone(&closed_flag),
                    rt_handle,
                });

                {
                    let mut sess_guard = session.lock().await;
                    sess_guard.reader_handle = Some(reader_handle);
                }

                return Ok(());
            }
        }

        let cli_path = crate::engine::platform::resolve_arduino_cli();
        let mut cmd = crate::engine::platform::arduino_cli_tokio_command(&cli_path);
        cmd.args([
            "monitor",
            "-p",
            &port,
            "-c",
            &format!("baudrate={}", baud_rate),
            "-q",
            "--raw",
        ]);
        cmd.stdin(std::process::Stdio::piped());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Io(format!("Failed to start serial monitor process: {}", e)))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let stdin = child.stdin.take();
        let shutdown_flag = Arc::new(AtomicBool::new(false));

        let session = Arc::new(Mutex::new(ActiveSerialSession {
            port: port.clone(),
            baud_rate,
            window_label: window_label.clone(),
            native_fd: None,
            shutdown_flag: Some(Arc::clone(&shutdown_flag)),
            closed_flag: None,
            reader_handle: None,
            child: Some(child),
            stdin,
            lock_guard: Some(os_lock_guard),
        }));

        {
            let mut sessions = self.sessions.lock().await;
            sessions.insert(port.clone(), Arc::clone(&session));
        }

        let sessions_ref = Arc::clone(&self.sessions);
        let port_name = port.clone();
        let win_label = window_label.clone();

        if let Some(mut stdout) = stdout {
            let app_clone = app.clone();
            let port_for_eof = port_name.clone();
            let win_for_eof = win_label.clone();
            let flag_eof = Arc::clone(&shutdown_flag);
            tokio::spawn(async move {
                let mut buffer = [0u8; 8192];
                let mut decoder = StreamingUtf8Decoder::new();
                let mut raw_batch: Vec<u8> = Vec::with_capacity(4096);
                let mut last_emit = tokio::time::Instant::now();
                let batch_window = tokio::time::Duration::from_millis(12);

                loop {
                    tokio::select! {
                        res = stdout.read(&mut buffer) => {
                            match res {
                                Ok(0) => {
                                    flush_batches(&mut raw_batch, &mut decoder, &app_clone, win_for_eof.as_deref(), true);
                                    let was_intentional_stop = flag_eof.load(Ordering::Relaxed);
                                    let mut sessions = sessions_ref.lock().await;
                                    if let Some(s_arc) = sessions.remove(&port_for_eof) {
                                        let mut s = s_arc.lock().await;
                                        Self::stop_session_internal(&mut s).await;
                                    }
                                    if !was_intentional_stop {
                                        emit_serial(&app_clone, win_for_eof.as_deref(), "serial-output", "\n[Serial Monitor] Port closed or disconnected.\n");
                                        emit_disconnect(&app_clone, win_for_eof.as_deref(), &port_for_eof);
                                    }
                                    break;
                                }
                                Ok(n) => {
                                    raw_batch.extend_from_slice(&buffer[..n]);
                                    decoder.push_bytes(&buffer[..n]);
                                    if decoder.pending_len() >= 4096 || raw_batch.len() >= 4096 || last_emit.elapsed() >= batch_window {
                                        flush_batches(&mut raw_batch, &mut decoder, &app_clone, win_for_eof.as_deref(), false);
                                        last_emit = tokio::time::Instant::now();
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                        _ = tokio::time::sleep(tokio::time::Duration::from_millis(10)), if decoder.has_pending() || !raw_batch.is_empty() => {
                            flush_batches(&mut raw_batch, &mut decoder, &app_clone, win_for_eof.as_deref(), false);
                            last_emit = tokio::time::Instant::now();
                        }
                    }
                }
            });
        }

        if let Some(stderr) = stderr {
            let app_clone = app.clone();
            let win_err = win_label.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    emit_serial(
                        &app_clone,
                        win_err.as_deref(),
                        "serial-output",
                        &format!("\n[Serial Error] {}\n", line),
                    );
                }
            });
        }

        Ok(())
    }
}
