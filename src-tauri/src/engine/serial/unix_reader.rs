use super::reader_common::{check_takeover_request, flush_batches};
use super::{emit_disconnect, emit_serial};
use super::{ActiveSerialSession, SerialMonitorManager, StreamingUtf8Decoder};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::Mutex;

fn is_fatal_errno(err: &std::io::Error) -> bool {
    matches!(
        err.raw_os_error(),
        Some(libc::EIO | libc::ENODEV | libc::EBADF)
    )
}

pub(super) struct UnixReaderConfig {
    pub raw_fd: libc::c_int,
    pub port_name: String,
    pub win_label: Option<String>,
    pub app: AppHandle,
    pub sessions: Arc<Mutex<HashMap<String, Arc<Mutex<ActiveSerialSession>>>>>,
    pub shutdown_flag: Arc<AtomicBool>,
    pub closed_flag: Arc<AtomicBool>,
    pub rt_handle: tokio::runtime::Handle,
}

pub(super) fn spawn_unix_reader(cfg: UnixReaderConfig) -> std::thread::JoinHandle<()> {
    let UnixReaderConfig {
        raw_fd,
        port_name,
        win_label,
        app: app_clone,
        sessions: sessions_ref,
        shutdown_flag: flag_reader,
        closed_flag: closed_reader,
        rt_handle,
    } = cfg;
    std::thread::spawn(move || {
        let mut pfd = libc::pollfd {
            fd: raw_fd,
            events: libc::POLLIN | libc::POLLERR | libc::POLLHUP,
            revents: 0,
        };
        let mut buf = [0u8; 8192];
        let mut decoder = StreamingUtf8Decoder::new();
        let mut raw_batch: Vec<u8> = Vec::with_capacity(4096);
        let mut last_emit = std::time::Instant::now();
        let mut last_takeover_check = std::time::Instant::now();
        let batch_window = std::time::Duration::from_millis(12);

        while !flag_reader.load(Ordering::SeqCst) {
            if last_takeover_check.elapsed() > std::time::Duration::from_millis(200) {
                last_takeover_check = std::time::Instant::now();
                if check_takeover_request(&port_name, &app_clone, win_label.as_deref()) {
                    break;
                }
            }

            let ret = unsafe { libc::poll(&mut pfd, 1, 15) };
            if ret > 0 {
                if pfd.revents & (libc::POLLERR | libc::POLLNVAL) != 0 {
                    break;
                }
                if pfd.revents & libc::POLLIN != 0 {
                    let n = unsafe {
                        libc::read(raw_fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len())
                    };
                    if n > 0 {
                        let slice = &buf[..n as usize];
                        raw_batch.extend_from_slice(slice);
                        decoder.push_bytes(slice);
                    } else if n < 0 && is_fatal_errno(&std::io::Error::last_os_error()) {
                        break;
                    }
                } else if pfd.revents & libc::POLLHUP != 0 {
                    let mut test_buf = [0u8; 1];
                    let n = unsafe {
                        libc::read(raw_fd, test_buf.as_mut_ptr() as *mut libc::c_void, 1)
                    };
                    if n < 0 && is_fatal_errno(&std::io::Error::last_os_error()) {
                        break;
                    }
                }
            }

            if (decoder.has_pending() || !raw_batch.is_empty())
                && (decoder.pending_len() >= 4096
                    || raw_batch.len() >= 4096
                    || last_emit.elapsed() >= batch_window)
            {
                flush_batches(
                    &mut raw_batch,
                    &mut decoder,
                    &app_clone,
                    win_label.as_deref(),
                    false,
                );
                last_emit = std::time::Instant::now();
            }
        }

        flush_batches(
            &mut raw_batch,
            &mut decoder,
            &app_clone,
            win_label.as_deref(),
            true,
        );

        if !closed_reader.swap(true, Ordering::SeqCst) {
            unsafe {
                libc::close(raw_fd);
            }
        }

        let is_active_shutdown = flag_reader.load(Ordering::SeqCst);
        rt_handle.spawn(async move {
            let mut sessions = sessions_ref.lock().await;
            if let Some(s_arc) = sessions.remove(&port_name) {
                let mut s = s_arc.lock().await;
                SerialMonitorManager::stop_session_internal(&mut s).await;
            }
            if !is_active_shutdown {
                emit_serial(
                    &app_clone,
                    win_label.as_deref(),
                    "serial-output",
                    &format!("\n[Serial Monitor] Port {} disconnected.\n", port_name),
                );
                emit_disconnect(&app_clone, win_label.as_deref(), &port_name);
            }
        });
    })
}
