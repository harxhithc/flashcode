use super::*;

#[tokio::test]
async fn run_captured_enforces_timeout_and_kills_child() {
    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "sleep 5"])
        .timeout(Duration::from_millis(120));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "ping -n 6 127.0.0.1 >nul"])
        .timeout(Duration::from_millis(120));

    let err = run_captured(spec).await.expect_err("should time out");
    assert!(matches!(err, AppError::Timeout(_)));
}

#[tokio::test]
async fn run_captured_respects_max_bytes_limit() {
    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "printf '0123456789abcdef'"])
        .max_bytes(Some(8));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "echo 0123456789abcdef"])
        .max_bytes(Some(8));

    let out = run_captured(spec).await.expect("should succeed");
    assert!(out.success);
    assert!(out.truncated);
    assert_eq!(out.stdout.len(), 8);
}

#[tokio::test]
async fn run_streaming_collects_lines_and_supports_cancellation() {
    let flag = Arc::new(AtomicBool::new(false));
    let flag_clone = Arc::clone(&flag);

    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "echo first; sleep 5"])
        .timeout(Duration::from_secs(5));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "echo first&& ping -n 6 127.0.0.1 >nul"])
        .timeout(Duration::from_secs(5));

    let mut lines = Vec::new();
    let res = run_streaming(spec, ProcessCancel::from_flag(flag), |_, line| {
        if !line.is_empty() {
            lines.push(line.to_string());
            flag_clone.store(true, Ordering::SeqCst);
        }
    })
    .await;

    assert!(res.is_err());
    assert_eq!(lines, vec!["first".to_string()]);
}

#[tokio::test]
async fn run_streaming_bounded_channel_drains_large_burst_without_deadlock() {
    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args([
            "-c",
            "i=1; while [ $i -le 2000 ]; do echo out_$i; echo err_$i >&2; i=$((i+1)); done",
        ])
        .timeout(Duration::from_secs(15));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args([
            "/Q",
            "/C",
            "for /L %i in (1,1,2000) do (echo out_%i& echo err_%i 1>&2)",
        ])
        .timeout(Duration::from_secs(15));

    let mut out_lines = Vec::new();
    let mut err_lines = Vec::new();
    let out = run_streaming(spec, ProcessCancel::none(), |source, line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        match source {
            StreamSource::Stdout => out_lines.push(trimmed.to_string()),
            StreamSource::Stderr => err_lines.push(trimmed.to_string()),
        }
    })
    .await
    .expect("large burst should drain cleanly");

    assert!(out.success);
    assert_eq!(out_lines.len(), 2000);
    assert_eq!(err_lines.len(), 2000);
    assert_eq!(out_lines.first().map(String::as_str), Some("out_1"));
    assert_eq!(out_lines.last().map(String::as_str), Some("out_2000"));
    assert_eq!(err_lines.first().map(String::as_str), Some("err_1"));
    assert_eq!(err_lines.last().map(String::as_str), Some("err_2000"));
}

#[tokio::test]
async fn run_streaming_with_flush_emits_idle_tick_and_flushes_on_cancel() {
    let flag = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    let flag_clone = Arc::clone(&flag);
    let notify_clone = Arc::clone(&notify);

    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "echo early; sleep 5"])
        .timeout(Duration::from_secs(5));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "echo early&& ping -n 6 127.0.0.1 >nul"])
        .timeout(Duration::from_secs(5));

    let mut pending = Vec::new();
    let mut flushed = Vec::new();
    let t0 = tokio::time::Instant::now();
    let res = run_streaming_with_flush(
        spec,
        ProcessCancel::from_flag(flag).with_notify(notify),
        Some(Duration::from_millis(32)),
        |ev| match ev {
            StreamEvent::Line(_, line) => {
                if !line.is_empty() {
                    pending.push(line.to_string());
                }
            }
            StreamEvent::Flush => {
                if !pending.is_empty() {
                    flushed.append(&mut pending);
                    flag_clone.store(true, Ordering::SeqCst);
                    notify_clone.notify_waiters();
                }
            }
        },
    )
    .await;

    assert!(res.is_err());
    assert_eq!(flushed, vec!["early".to_string()]);
    let max_wait = if cfg!(windows) {
        Duration::from_millis(1500)
    } else {
        Duration::from_millis(500)
    };
    assert!(
        t0.elapsed() < max_wait,
        "expected idle flush before sleep completed, got {:?}",
        t0.elapsed()
    );
}

#[tokio::test]
async fn run_streaming_cancel_flushes_pending_lines_before_return() {
    let flag = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    let flag_clone = Arc::clone(&flag);
    let notify_clone = Arc::clone(&notify);

    #[cfg(unix)]
    let spec = ProcessSpec::new("sh")
        .args(["-c", "echo last_before_cancel; sleep 5"])
        .timeout(Duration::from_secs(5));
    #[cfg(windows)]
    let spec = ProcessSpec::new("cmd")
        .args(["/C", "echo last_before_cancel&& ping -n 6 127.0.0.1 >nul"])
        .timeout(Duration::from_secs(5));

    let mut pending = Vec::new();
    let mut flushed = Vec::new();
    let res = run_streaming_with_flush(
        spec,
        ProcessCancel::from_flag(flag).with_notify(notify),
        Some(Duration::from_secs(60)),
        |ev| match ev {
            StreamEvent::Line(_, line) => {
                if !line.is_empty() {
                    pending.push(line.to_string());
                    flag_clone.store(true, Ordering::SeqCst);
                    notify_clone.notify_waiters();
                }
            }
            StreamEvent::Flush => flushed.append(&mut pending),
        },
    )
    .await;

    assert!(res.is_err());
    assert_eq!(flushed, vec!["last_before_cancel".to_string()]);
}
