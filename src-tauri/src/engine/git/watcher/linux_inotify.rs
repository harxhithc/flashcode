use super::filters::{is_ignored_watch_path, should_watch_subdir};
use super::{MAX_DIR_DEPTH, MAX_INOTIFY_WATCHES};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub(super) struct LinuxInotifyWatcher {
    async_fd: tokio::io::unix::AsyncFd<std::os::fd::OwnedFd>,
    wd_to_path: HashMap<i32, PathBuf>,
    watched_paths: HashSet<PathBuf>,
    roots: Vec<PathBuf>,
}

impl LinuxInotifyWatcher {
    pub(super) fn new(watch_root: &Path, sketch_dir: &Path) -> Option<Self> {
        use std::os::fd::FromRawFd;

        let raw_fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        if raw_fd < 0 {
            return None;
        }
        let owned_fd = unsafe { std::os::fd::OwnedFd::from_raw_fd(raw_fd) };
        let async_fd = unsafe {
            tokio::io::unix::AsyncFd::register_with_interest(
                owned_fd,
                tokio::io::Interest::READABLE,
            )
        }
        .ok()?;

        let mut roots = vec![watch_root.to_path_buf()];
        if sketch_dir != watch_root {
            roots.push(sketch_dir.to_path_buf());
        }

        let mut watcher = Self {
            async_fd,
            wd_to_path: HashMap::new(),
            watched_paths: HashSet::new(),
            roots: roots.clone(),
        };
        for root in &roots {
            watcher.add_tree_watches(root, root, 0);
        }
        if watcher.wd_to_path.is_empty() {
            return None;
        }
        Some(watcher)
    }

    pub(super) fn refresh_tree_watches(&mut self, watch_root: &Path) {
        self.add_tree_watches(watch_root, watch_root, 0);
    }

    fn add_tree_watches(&mut self, base_root: &Path, dir: &Path, depth: usize) {
        if depth > MAX_DIR_DEPTH || self.watched_paths.len() >= MAX_INOTIFY_WATCHES {
            return;
        }
        let rel = dir.strip_prefix(base_root).unwrap_or(Path::new(""));
        if !should_watch_subdir(rel) {
            return;
        }
        self.add_single_watch(dir);
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && !p.is_symlink() {
                self.add_tree_watches(base_root, &p, depth + 1);
            }
        }
    }

    fn add_single_watch(&mut self, dir: &Path) {
        use std::ffi::CString;
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;

        if self.watched_paths.contains(dir) || self.watched_paths.len() >= MAX_INOTIFY_WATCHES {
            return;
        }
        let Ok(c_path) = CString::new(dir.as_os_str().as_bytes()) else {
            return;
        };
        let mask = libc::IN_CREATE
            | libc::IN_DELETE
            | libc::IN_MODIFY
            | libc::IN_CLOSE_WRITE
            | libc::IN_MOVED_FROM
            | libc::IN_MOVED_TO
            | libc::IN_DELETE_SELF
            | libc::IN_MOVE_SELF;
        let wd =
            unsafe { libc::inotify_add_watch(self.async_fd.as_raw_fd(), c_path.as_ptr(), mask) };
        if wd >= 0 {
            self.watched_paths.insert(dir.to_path_buf());
            self.wd_to_path.insert(wd, dir.to_path_buf());
        }
    }

    pub(super) async fn wait_readable(
        &self,
    ) -> std::io::Result<tokio::io::unix::AsyncFdReadyGuard<'_, std::os::fd::OwnedFd>> {
        self.async_fd.readable().await
    }

    pub(super) fn drain_events(&mut self) -> bool {
        use std::os::fd::AsRawFd;

        let mut buf = [0u8; 4096];
        let mut saw_relevant = false;
        let event_size = std::mem::size_of::<libc::inotify_event>();

        loop {
            let bytes_read = unsafe {
                libc::read(
                    self.async_fd.as_raw_fd(),
                    buf.as_mut_ptr() as *mut libc::c_void,
                    buf.len(),
                )
            };
            if bytes_read <= 0 {
                break;
            }
            let total = bytes_read as usize;
            let mut offset = 0usize;
            while offset + event_size <= total {
                let ev = unsafe {
                    std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const libc::inotify_event)
                };
                let name_start = offset + event_size;
                let name_end = (name_start + ev.len as usize).min(total);
                let name_str = if ev.len > 0 && name_start < name_end {
                    let slice = &buf[name_start..name_end];
                    let nul_pos = slice.iter().position(|b| *b == 0).unwrap_or(slice.len());
                    String::from_utf8_lossy(&slice[..nul_pos]).to_string()
                } else {
                    String::new()
                };

                if let Some(dir_path) = self.wd_to_path.get(&ev.wd).cloned() {
                    let full_path = if name_str.is_empty() {
                        dir_path.clone()
                    } else {
                        dir_path.join(&name_str)
                    };
                    let base_root = self
                        .roots
                        .iter()
                        .find(|r| full_path.starts_with(r))
                        .cloned()
                        .unwrap_or_else(|| dir_path.clone());
                    let rel = full_path.strip_prefix(&base_root).unwrap_or(&full_path);

                    if !is_ignored_watch_path(rel) {
                        saw_relevant = true;
                        if (ev.mask & libc::IN_ISDIR) != 0
                            && (ev.mask & (libc::IN_CREATE | libc::IN_MOVED_TO)) != 0
                        {
                            self.add_tree_watches(&base_root, &full_path, 1);
                        }
                    }
                } else {
                    saw_relevant = true;
                }

                offset += event_size + ev.len as usize;
            }
        }
        saw_relevant
    }
}
