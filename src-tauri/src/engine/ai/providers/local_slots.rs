use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore};

use super::endpoints::normalize_slot_key;
use super::stream::{await_with_cancel, emit_stream_event, is_cancelled, StreamEventSink};
use super::AiStreamDeltaEvent;

const LOCAL_SLOT_QUEUE_NOTICE_DELAY: Duration = Duration::from_millis(200);
/// Per-endpoint concurrency gate (`Semaphore(1)`) serializing completion requests
/// to local inference servers so concurrent turns do not thrash KV-cache slots.
pub struct LocalSlotCoordinator {
    semaphores: Mutex<HashMap<String, Arc<Semaphore>>>,
}

impl LocalSlotCoordinator {
    pub fn new() -> Self {
        Self {
            semaphores: Mutex::new(HashMap::new()),
        }
    }

    pub fn semaphore_for(&self, base_url: &str) -> Arc<Semaphore> {
        let key = normalize_slot_key(base_url);
        let mut guard = self.semaphores.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            guard
                .entry(key)
                .or_insert_with(|| Arc::new(Semaphore::new(1))),
        )
    }
}

impl Default for LocalSlotCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

static LOCAL_SLOT_COORDINATOR: OnceLock<LocalSlotCoordinator> = OnceLock::new();

pub fn local_slot_coordinator() -> &'static LocalSlotCoordinator {
    LOCAL_SLOT_COORDINATOR.get_or_init(LocalSlotCoordinator::new)
}
pub async fn acquire_local_slot_with_cancel(
    base_url: &str,
    app: Option<&tauri::AppHandle>,
    sink: Option<&StreamEventSink>,
    cancel_flag: &Option<Arc<AtomicBool>>,
    cancel_notify: &Option<Arc<Notify>>,
) -> Result<OwnedSemaphorePermit, String> {
    let sem = local_slot_coordinator().semaphore_for(base_url);
    if is_cancelled(cancel_flag) {
        return Err("Aborted by user.".to_string());
    }
    if let Ok(permit) = sem.clone().try_acquire_owned() {
        return Ok(permit);
    }
    match await_with_cancel(
        tokio::time::timeout(LOCAL_SLOT_QUEUE_NOTICE_DELAY, sem.clone().acquire_owned()),
        cancel_flag,
        cancel_notify,
    )
    .await?
    {
        Ok(Ok(permit)) => Ok(permit),
        Ok(Err(_)) => Err("Local slot coordinator closed.".to_string()),
        Err(_elapsed) => {
            emit_stream_event(
                app,
                sink,
                AiStreamDeltaEvent {
                    delta: String::new(),
                    is_tool_call: false,
                    tool_name: None,
                    turn_start: false,
                    phase: Some("queued".to_string()),
                    reasoning_delta: None,
                    token_count: None,
                    elapsed_ms: None,
                },
            );
            await_with_cancel(sem.acquire_owned(), cancel_flag, cancel_notify)
                .await?
                .map_err(|_| "Local slot coordinator closed.".to_string())
        }
    }
}
