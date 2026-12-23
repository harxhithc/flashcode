use super::{
    emit_event, emit_serial, get_lock_dir, port_to_takeover_filename, StreamingUtf8Decoder,
    TakeoverRequest,
};
use tauri::AppHandle;

pub(super) fn check_takeover_request(
    port_name: &str,
    app: &AppHandle,
    win_label: Option<&str>,
) -> bool {
    let takeover_path = get_lock_dir().join(port_to_takeover_filename(port_name));
    if !takeover_path.exists() {
        return false;
    }
    let Ok(content) = std::fs::read_to_string(&takeover_path) else {
        return false;
    };
    let req: Option<TakeoverRequest> = serde_json::from_str(&content).ok();
    let new_desc = req
        .map(|r| {
            format!(
                "PID {} (window '{}')",
                r.requested_by_pid, r.requested_by_window
            )
        })
        .unwrap_or_else(|| "another FlashCode instance".to_string());

    emit_serial(
        app,
        win_label,
        "serial-output",
        &format!(
            "\n[Serial Monitor] Port {} was taken over by {}.\n",
            port_name, new_desc
        ),
    );
    emit_event(
        app,
        win_label,
        "port-taken-over",
        serde_json::json!({
            "port": port_name,
            "reason": "external_takeover"
        }),
    );
    let _ = std::fs::remove_file(&takeover_path);
    true
}

pub(super) fn flush_batches(
    raw_batch: &mut Vec<u8>,
    decoder: &mut StreamingUtf8Decoder,
    app: &AppHandle,
    win_label: Option<&str>,
    final_flush: bool,
) {
    if !raw_batch.is_empty() {
        emit_event(app, win_label, "serial-bytes", raw_batch.clone());
        raw_batch.clear();
    }
    let decoded = if final_flush {
        decoder.flush_remaining()
    } else {
        decoder.decode_available()
    };
    if let Some(chunk) = decoded {
        emit_serial(app, win_label, "serial-output", &chunk);
    }
}
