use std::path::Path;
use std::sync::Arc;
use tokio::sync::Notify;

pub(super) struct WindowsDirWatcher {
    stop_event: isize,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl WindowsDirWatcher {
    pub(super) fn start(watch_root: &Path, wake: Arc<Notify>) -> Option<Self> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{
            CloseHandle, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
            FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
            FILE_NOTIFY_CHANGE_LAST_WRITE,
        };
        use windows_sys::Win32::System::Threading::{
            CreateEventW, WaitForMultipleObjects, INFINITE,
        };

        let stop_event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if stop_event.is_null() {
            return None;
        }

        let wide_path: Vec<u16> = watch_root
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let notify_filter = FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_LAST_WRITE;
        let change_handle =
            unsafe { FindFirstChangeNotificationW(wide_path.as_ptr(), 1, notify_filter) };
        if change_handle == INVALID_HANDLE_VALUE || change_handle.is_null() {
            unsafe {
                CloseHandle(stop_event);
            }
            return None;
        }

        // Convert raw HANDLE pointers to isize so they can safely move to the watcher thread.
        let stop_raw = stop_event as isize;
        let change_raw = change_handle as isize;
        let root_owned = watch_root.to_path_buf();
        let thread = std::thread::spawn(move || {
            let stop_h = stop_raw as HANDLE;
            let mut change_h = change_raw as HANDLE;
            let mut backoff_ms = 250u32;
            loop {
                let handles = [stop_h, change_h];
                let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
                if wait == WAIT_OBJECT_0 {
                    break;
                }
                if wait == WAIT_OBJECT_0 + 1 {
                    wake.notify_waiters();
                    if unsafe { FindNextChangeNotification(change_h) } != 0 {
                        backoff_ms = 250;
                        continue;
                    }
                }
                unsafe {
                    FindCloseChangeNotification(change_h);
                }
                // Re-arm watcher after transient failures (e.g. root replaced or buffer overflow).
                let retry_wide: Vec<u16> = root_owned
                    .as_os_str()
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                let next_h = loop {
                    let stop_wait = unsafe { WaitForMultipleObjects(1, &stop_h, 0, backoff_ms) };
                    if stop_wait == WAIT_OBJECT_0 || !root_owned.is_dir() {
                        return;
                    }
                    backoff_ms = (backoff_ms * 2).min(5_000);
                    let candidate = unsafe {
                        FindFirstChangeNotificationW(retry_wide.as_ptr(), 1, notify_filter)
                    };
                    if candidate != INVALID_HANDLE_VALUE && !candidate.is_null() {
                        break candidate;
                    }
                };
                change_h = next_h;
                wake.notify_waiters();
            }
            unsafe {
                FindCloseChangeNotification(change_h);
            }
        });

        Some(Self {
            stop_event: stop_raw,
            thread: Some(thread),
        })
    }
}

impl Drop for WindowsDirWatcher {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::System::Threading::SetEvent;
        let stop_h = self.stop_event as HANDLE;
        unsafe {
            SetEvent(stop_h);
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        unsafe {
            CloseHandle(stop_h);
        }
    }
}
