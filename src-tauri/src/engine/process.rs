use crate::engine::error::AppError;
use crate::engine::platform::{arduino_cli_tokio_command, bg_tokio_command};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::sync::{mpsc, watch, Notify};

const DEFAULT_MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;
const STREAM_CHANNEL_CAPACITY: usize = 512;

/// Which output stream a streamed line or chunk originated from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamSource {
    Stdout,
    Stderr,
}

/// Event delivered by `run_streaming_with_flush`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamEvent<'a> {
    Line(StreamSource, &'a str),
    Flush,
}

/// Reason a streaming process was cancelled before completion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CancelReason {
    UserCancelled,
    AppShutdown,
}

/// Cancellation handle checked by `run_streaming`.
#[derive(Clone, Default)]
pub struct ProcessCancel {
    flag: Option<Arc<AtomicBool>>,
    notify: Option<Arc<Notify>>,
    shutdown_rx: Option<watch::Receiver<bool>>,
}

impl ProcessCancel {
    pub fn none() -> Self {
        Self::default()
    }

    pub fn from_flag(flag: Arc<AtomicBool>) -> Self {
        Self {
            flag: Some(flag),
            notify: None,
            shutdown_rx: None,
        }
    }

    pub fn with_notify(mut self, notify: Arc<Notify>) -> Self {
        self.notify = Some(notify);
        self
    }

    pub fn with_shutdown(mut self, shutdown_rx: watch::Receiver<bool>) -> Self {
        self.shutdown_rx = Some(shutdown_rx);
        self
    }

    pub fn flag_ptr(&self) -> Option<&Arc<AtomicBool>> {
        self.flag.as_ref()
    }

    fn check_now(&self) -> Option<CancelReason> {
        if let Some(rx) = &self.shutdown_rx {
            if *rx.borrow() {
                return Some(CancelReason::AppShutdown);
            }
        }
        if let Some(flag) = &self.flag {
            if flag.load(Ordering::SeqCst) {
                return Some(CancelReason::UserCancelled);
            }
        }
        None
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.check_now().is_some()
    }

    pub(crate) fn notify_ptr(&self) -> Option<&Arc<Notify>> {
        self.notify.as_ref()
    }

    pub(crate) fn shutdown_rx(&self) -> Option<watch::Receiver<bool>> {
        self.shutdown_rx.clone()
    }
}

/// Declarative specification for running an external OS child process.
#[derive(Debug, Clone)]
pub struct ProcessSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub env: Vec<(OsString, OsString)>,
    pub env_remove: Vec<OsString>,
    pub timeout: Duration,
    pub max_bytes: Option<usize>,
    pub arduino_cli: bool,
}

impl ProcessSpec {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
            cwd: None,
            env: Vec::new(),
            env_remove: Vec::new(),
            timeout: Duration::from_secs(30),
            max_bytes: Some(DEFAULT_MAX_CAPTURE_BYTES),
            arduino_cli: false,
        }
    }

    pub fn arduino_cli(program: impl Into<PathBuf>) -> Self {
        let mut spec = Self::new(program);
        spec.arduino_cli = true;
        spec
    }

    pub fn arg(mut self, arg: impl Into<OsString>) -> Self {
        self.args.push(arg.into());
        self
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    pub fn cwd(mut self, dir: impl Into<PathBuf>) -> Self {
        self.cwd = Some(dir.into());
        self
    }

    pub fn env(mut self, key: impl Into<OsString>, val: impl Into<OsString>) -> Self {
        self.env.push((key.into(), val.into()));
        self
    }

    pub fn env_remove(mut self, key: impl Into<OsString>) -> Self {
        self.env_remove.push(key.into());
        self
    }

    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn max_bytes(mut self, max_bytes: Option<usize>) -> Self {
        self.max_bytes = max_bytes;
        self
    }

    fn build_command(&self) -> tokio::process::Command {
        let mut cmd = if self.arduino_cli {
            arduino_cli_tokio_command(&self.program)
        } else {
            bg_tokio_command(&self.program)
        };
        if let Some(dir) = &self.cwd {
            cmd.current_dir(dir);
        }
        if !self.args.is_empty() {
            cmd.args(&self.args);
        }
        for key in &self.env_remove {
            cmd.env_remove(key);
        }
        for (k, v) in &self.env {
            cmd.env(k, v);
        }
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        cmd.process_group(0);
        cmd
    }
}

/// Captured result from a completed child process.
#[derive(Debug, Clone)]
pub struct ProcessOutput {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

struct ProcessGroupChild {
    child: tokio::process::Child,
    #[cfg(windows)]
    job: Option<crate::engine::process_win::WinJobGuard>,
}
impl ProcessGroupChild {
    async fn kill_group(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.child.id() {
            // Negative PID targets the entire process group so grandchildren (avrdude, esptool) are killed too.
            unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
        }
        #[cfg(windows)]
        crate::engine::process_win::kill_child_tree_async(self.job.as_ref(), &self.child).await;
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}
impl std::ops::Deref for ProcessGroupChild {
    type Target = tokio::process::Child;
    fn deref(&self) -> &Self::Target {
        &self.child
    }
}
impl std::ops::DerefMut for ProcessGroupChild {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.child
    }
}
impl Drop for ProcessGroupChild {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.child.id() {
            unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
        }
        #[cfg(windows)]
        crate::engine::process_win::kill_child_tree_on_drop(self.job.take(), &mut self.child);
    }
}
fn spawn_spec(spec: &ProcessSpec) -> Result<ProcessGroupChild, AppError> {
    let mut cmd = spec.build_command();
    let child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(format!(
                "Executable '{}' was not found",
                spec.program.display()
            ))
        } else {
            AppError::Io(format!(
                "Failed to spawn '{}': {}",
                spec.program.display(),
                e
            ))
        }
    })?;
    #[cfg(windows)]
    let job = crate::engine::process_win::WinJobGuard::attach(&child);
    Ok(ProcessGroupChild {
        child,
        #[cfg(windows)]
        job,
    })
}

async fn read_bounded<R: AsyncRead + Unpin>(
    reader: Option<R>,
    limit: Option<usize>,
) -> (Vec<u8>, bool) {
    let Some(mut r) = reader else {
        return (Vec::new(), false);
    };
    let Some(max) = limit else {
        let mut buf = Vec::new();
        let _ = r.read_to_end(&mut buf).await;
        return (buf, false);
    };

    let mut buf = Vec::with_capacity(max.min(64 * 1024));
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match r.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < max {
                    let take = (max - buf.len()).min(n);
                    buf.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (buf, truncated)
}

/// Runs a process to completion, capturing bounded stdout/stderr with `kill_on_drop(true)` and timeout.
pub async fn run_captured(spec: ProcessSpec) -> Result<ProcessOutput, AppError> {
    let mut child = spawn_spec(&spec)?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let limit = spec.max_bytes;

    let wait_future = async {
        let (status_res, (stdout_bytes, out_trunc), (stderr_bytes, err_trunc)) = tokio::join!(
            child.wait(),
            read_bounded(stdout_pipe, limit),
            read_bounded(stderr_pipe, limit),
        );
        let status = status_res.map_err(|e| {
            AppError::Io(format!(
                "Failed waiting for '{}': {}",
                spec.program.display(),
                e
            ))
        })?;
        Ok::<ProcessOutput, AppError>(ProcessOutput {
            success: status.success(),
            exit_code: status.code(),
            stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
            stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
            truncated: out_trunc || err_trunc,
        })
    };

    match tokio::time::timeout(spec.timeout, wait_future).await {
        Ok(res) => res,
        Err(_) => {
            child.kill_group().await;
            Err(timeout_err(&spec))
        }
    }
}

fn timeout_err(spec: &ProcessSpec) -> AppError {
    AppError::Timeout(format!(
        "'{}' timed out after {}s",
        Path::new(&spec.program)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("process"),
        spec.timeout.as_secs()
    ))
}

/// Runs a process while streaming lines (splitting on `\n` or `\r`) to `on_line`,
/// enforcing `kill_on_drop(true)`, timeout, and optional cancellation.
pub async fn run_streaming<F>(
    spec: ProcessSpec,
    cancel: ProcessCancel,
    mut on_line: F,
) -> Result<ProcessOutput, AppError>
where
    F: FnMut(StreamSource, &str),
{
    run_streaming_with_flush(spec, cancel, None, |ev| {
        if let StreamEvent::Line(src, line) = ev {
            on_line(src, line);
        }
    })
    .await
}

/// Runs a process like `run_streaming`, bounding the pipe queue and emitting `StreamEvent::Flush`
/// after `flush_interval` of pending lines as well as on completion, cancellation, or timeout.
pub async fn run_streaming_with_flush<F>(
    spec: ProcessSpec,
    cancel: ProcessCancel,
    flush_interval: Option<Duration>,
    mut on_event: F,
) -> Result<ProcessOutput, AppError>
where
    F: FnMut(StreamEvent<'_>),
{
    if let Some(reason) = cancel.check_now() {
        return Err(cancel_error(reason));
    }

    let mut child = spawn_spec(&spec)?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let limit = spec.max_bytes;

    let (tx, mut rx) = mpsc::channel::<(StreamSource, String)>(STREAM_CHANNEL_CAPACITY);

    let out_tx = tx.clone();
    let out_task = tokio::spawn(async move {
        stream_pipe_lines(stdout_pipe, StreamSource::Stdout, limit, out_tx).await
    });
    let err_tx = tx.clone();
    let err_task = tokio::spawn(async move {
        stream_pipe_lines(stderr_pipe, StreamSource::Stderr, limit, err_tx).await
    });
    drop(tx);

    let deadline = tokio::time::Instant::now() + spec.timeout;
    let mut shutdown_rx = cancel.shutdown_rx.clone();
    let mut exit_status: Option<std::process::ExitStatus> = None;
    let mut channel_open = true;
    let mut flush_deadline: Option<tokio::time::Instant> = None;

    let use_poll = cancel.flag.is_some() && cancel.notify.is_none();
    loop {
        // Register the Notify waiter before checking the flag to prevent lost wakeups.
        let notified = cancel.notify.as_ref().map(|n| n.notified());
        tokio::pin!(notified);
        if let Some(n) = notified.as_mut().as_pin_mut() {
            n.enable();
        }
        if let Some(reason) = cancel.check_now() {
            child.kill_group().await;
            let drained = tokio::time::timeout(Duration::from_millis(500), async {
                while let Some((src, line)) = rx.recv().await {
                    on_event(StreamEvent::Line(src, &line));
                }
            })
            .await
            .is_ok();
            rx.close();
            if drained {
                let _ = (out_task.await, err_task.await);
            } else {
                while let Ok((src, line)) = rx.try_recv() {
                    on_event(StreamEvent::Line(src, &line));
                }
                out_task.abort();
                err_task.abort();
            }
            on_event(StreamEvent::Flush);
            return Err(cancel_error(reason));
        }
        if exit_status.is_some() && !channel_open {
            break;
        }
        let poll_interval = tokio::time::sleep(if use_poll {
            Duration::from_millis(150)
        } else {
            spec.timeout
        });
        tokio::pin!(poll_interval);

        tokio::select! {
            biased;
            maybe_msg = rx.recv(), if channel_open => {
                if let Some((src, line)) = maybe_msg {
                    on_event(StreamEvent::Line(src, &line));
                    if let Some(interval) = flush_interval {
                        let now = tokio::time::Instant::now();
                        let fd = flush_deadline.get_or_insert(now + interval);
                        if now >= *fd { flush_deadline = None; on_event(StreamEvent::Flush); }
                    }
                } else { channel_open = false; }
            }
            _ = async { if let Some(fd) = flush_deadline { tokio::time::sleep_until(fd).await; } }, if flush_deadline.is_some() => {
                flush_deadline = None;
                on_event(StreamEvent::Flush);
            }
            status_res = child.wait(), if exit_status.is_none() => {
                exit_status = Some(status_res.map_err(|e| AppError::Io(format!("Failed waiting for '{}': {}", spec.program.display(), e)))?);
            }
            _ = async { if let Some(n) = notified.as_mut().as_pin_mut() { n.await; } }, if cancel.notify.is_some() => {}
            _ = async {
                if let Some(ref mut srx) = shutdown_rx { let _ = srx.changed().await; }
                else { std::future::pending::<()>().await; }
            } => {}
            _ = tokio::time::sleep_until(deadline) => {
                child.kill_group().await;
                rx.close();
                out_task.abort();
                err_task.abort();
                on_event(StreamEvent::Flush);
                return Err(timeout_err(&spec));
            }
            _ = &mut poll_interval, if use_poll => {}
        }
    }

    on_event(StreamEvent::Flush);
    let (stdout, out_trunc) = out_task.await.unwrap_or_default();
    let (stderr, err_trunc) = err_task.await.unwrap_or_default();
    let status = exit_status.ok_or_else(|| AppError::Io("Missing child exit status".into()))?;

    Ok(ProcessOutput {
        success: status.success(),
        exit_code: status.code(),
        stdout,
        stderr,
        truncated: out_trunc || err_trunc,
    })
}

fn cancel_error(reason: CancelReason) -> AppError {
    match reason {
        CancelReason::UserCancelled => AppError::Toolchain("Operation cancelled by user.".into()),
        CancelReason::AppShutdown => {
            AppError::Toolchain("Operation paused due to application exit.".into())
        }
    }
}

async fn stream_pipe_lines<R: AsyncRead + Unpin>(
    pipe: Option<R>,
    source: StreamSource,
    limit: Option<usize>,
    tx: mpsc::Sender<(StreamSource, String)>,
) -> (String, bool) {
    let Some(r) = pipe else {
        return (String::new(), false);
    };
    let mut reader = BufReader::new(r);
    let mut collected = String::new();
    let mut truncated = false;
    let mut line_buf = Vec::new();

    loop {
        line_buf.clear();
        match read_until_cr_or_lf(&mut reader, &mut line_buf).await {
            Ok(0) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&line_buf);
                let trimmed = text.trim_end_matches(&['\r', '\n'][..]);
                if tx.send((source, trimmed.to_string())).await.is_err() {
                    break;
                }
                append_bounded(&mut collected, trimmed, limit, &mut truncated);
                append_bounded(&mut collected, "\n", limit, &mut truncated);
            }
            Err(_) => break,
        }
    }

    (collected, truncated)
}

async fn read_until_cr_or_lf<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    out: &mut Vec<u8>,
) -> std::io::Result<usize> {
    let mut total = 0usize;
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(total);
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n' || b == b'\r') {
            let take = pos + 1;
            out.extend_from_slice(&available[..take]);
            reader.consume(take);
            total += take;
            return Ok(total);
        }
        let len = available.len();
        out.extend_from_slice(available);
        reader.consume(len);
        total += len;
        if out.len() >= 16 * 1024 {
            return Ok(total);
        }
    }
}

fn append_bounded(target: &mut String, text: &str, limit: Option<usize>, truncated: &mut bool) {
    let Some(max) = limit else {
        target.push_str(text);
        return;
    };
    if target.len() >= max {
        *truncated = true;
        return;
    }
    let remaining = max - target.len();
    if text.len() <= remaining {
        target.push_str(text);
    } else {
        let mut end = remaining;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        target.push_str(&text[..end]);
        *truncated = true;
    }
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod tests;
