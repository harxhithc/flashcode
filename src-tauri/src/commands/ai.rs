use crate::commands::map_policy_or_err;
use crate::engine::ai::{AiEngine, ErrorTranslationRequest, ErrorTranslationResponse};
use crate::engine::error::AppError;
use crate::engine::process::ProcessCancel;
use crate::state::{AgentCancelManager, AppState};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::AppHandle;

struct AgentCancelGuard {
    manager: Arc<AgentCancelManager>,
    key: Option<String>,
    flag: Option<Arc<AtomicBool>>,
}

impl AgentCancelGuard {
    fn new(manager: Arc<AgentCancelManager>, key: String, flag: Arc<AtomicBool>) -> Self {
        Self {
            manager,
            key: Some(key),
            flag: Some(flag),
        }
    }
}

impl Drop for AgentCancelGuard {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            if let Some(flag) = self.flag.take() {
                self.manager.unregister_if_unused(&key, &flag);
            } else {
                self.manager.unregister(&key);
            }
        }
    }
}

#[tauri::command]
pub async fn ai_translate_error(req: ErrorTranslationRequest) -> ErrorTranslationResponse {
    AiEngine::new().translate_error(req).await
}

#[tauri::command]
pub async fn cancel_agent_request(
    cancel_key: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<bool, AppError> {
    let agent_cancelled = state.agent_cancels.cancel(&cancel_key);
    let build_cancelled = state.toolchain.cancel_build(Some(window.label()));
    Ok(agent_cancelled || build_cancelled)
}

#[tauri::command]
pub async fn ai_chat_request(
    mut req: crate::engine::ai::AiChatHttpRequest,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<crate::engine::ai::AiChatHttpResponse, AppError> {
    if req.stream.is_none() {
        req.stream = Some(true);
    }
    let cancel_key = req
        .cancel_key
        .clone()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    let (flag_opt, notify_opt, _cancel_guard) = if let Some(ref key) = cancel_key {
        let (flag, notify) = state.agent_cancels.register(key);
        let guard = AgentCancelGuard::new(
            Arc::clone(&state.agent_cancels),
            key.clone(),
            Arc::clone(&flag),
        );
        (Some(flag), Some(notify), Some(guard))
    } else {
        (None, None, None)
    };
    let client =
        if crate::engine::ai::providers::is_local_ai_provider(&req.provider_id, &req.base_url) {
            state.local_http()
        } else {
            state.http()
        };
    crate::engine::ai::providers::chat_completion_with_cancel(
        req,
        Some(&app),
        client,
        flag_opt,
        notify_opt,
    )
    .await
    .map_err(|e| map_policy_or_err(e, AppError::Network))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelProfileResponse {
    pub resolved_model: String,
    pub capabilities: crate::engine::ai::ProviderCapabilities,
    pub cached: bool,
}

#[tauri::command]
pub async fn ai_resolve_active_model_profile(
    provider_id: String,
    base_url: String,
    selected_model: String,
    state: tauri::State<'_, AppState>,
) -> Result<ResolvedModelProfileResponse, AppError> {
    let trimmed_model = selected_model.trim();
    let is_lmstudio = crate::engine::ai::providers::is_lmstudio_provider(&provider_id, &base_url);
    let should_probe = is_lmstudio
        && (trimmed_model.is_empty() || trimmed_model.eq_ignore_ascii_case("local-model"));

    let (resolved_model, snap, cached) = if should_probe {
        let (snap, cached) = crate::engine::ai::providers::resolve_local_model_profile_cached(
            state.local_http(),
            &provider_id,
            &base_url,
            None,
        )
        .await;
        let model_id = snap.resolved_model.clone().unwrap_or_else(|| {
            if trimmed_model.is_empty() {
                "local-model".to_string()
            } else {
                trimmed_model.to_string()
            }
        });
        (model_id, Some(snap), cached)
    } else {
        let model_id = if trimmed_model.is_empty() {
            "local-model".to_string()
        } else {
            trimmed_model.to_string()
        };
        (model_id, None, false)
    };

    let mut capabilities =
        crate::engine::ai::resolve_provider_capabilities(&provider_id, &base_url, &resolved_model);
    if let Some(s) = snap {
        if let Some(ctx) = s.context_length.filter(|&c| c > 0) {
            capabilities.context_window = ctx;
        }
        if let Some(vis) = s.supports_vision {
            capabilities.supports_vision = vis;
        }
        if let Some(tools) = s.supports_tools {
            capabilities.supports_native_tools = tools;
        }
    }

    Ok(ResolvedModelProfileResponse {
        resolved_model,
        capabilities,
        cached,
    })
}

#[tauri::command]
pub async fn ai_test_connection(
    req: crate::engine::ai::AiTestConnectionRequest,
) -> crate::engine::ai::AiTestConnectionResponse {
    AiEngine::new().test_connection(req).await
}

#[tauri::command]
pub async fn ai_list_models(
    req: crate::engine::ai::AiListModelsRequest,
) -> crate::engine::ai::AiListModelsResponse {
    AiEngine::new().list_models(req).await
}

#[tauri::command]
pub async fn set_api_key(provider: String, api_key: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || crate::engine::secrets::set_api_key(provider, api_key))
        .await
        .map_err(|e| AppError::Keychain(format!("Failed to access keychain task: {}", e)))?
        .map_err(AppError::Keychain)
}

#[tauri::command]
pub async fn get_api_key(provider: String) -> Result<Option<String>, AppError> {
    tokio::task::spawn_blocking(move || crate::engine::secrets::get_api_key(provider))
        .await
        .map_err(|e| AppError::Keychain(format!("Failed to access keychain task: {}", e)))?
        .map_err(AppError::Keychain)
}

#[tauri::command]
pub async fn delete_api_key(provider: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || crate::engine::secrets::delete_api_key(provider))
        .await
        .map_err(|e| AppError::Keychain(format!("Failed to access keychain task: {}", e)))?
        .map_err(AppError::Keychain)
}

#[tauri::command]
pub async fn list_configured_providers() -> Result<Vec<String>, AppError> {
    tokio::task::spawn_blocking(crate::engine::secrets::list_configured_providers)
        .await
        .map_err(|e| AppError::Keychain(format!("Failed to access keychain task: {}", e)))?
        .map_err(AppError::Keychain)
}

#[tauri::command]
pub async fn clear_agent_attachments(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    crate::extensions::provider().clear_attachments(&state);
    Ok(())
}

#[tauri::command]
pub async fn remove_agent_attachment(
    attachment_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    crate::extensions::provider().remove_attachment(&state, &attachment_id);
    Ok(())
}

#[tauri::command]
pub async fn process_agent_attachment(
    file_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<crate::extensions::ProcessedAttachment, AppError> {
    let app_state = state.inner();
    #[cfg(feature = "proprietary")]
    {
        let store = std::sync::Arc::clone(&app_state.attachments);
        tokio::task::spawn_blocking(move || store.process_attachment(file_path))
            .await
            .map_err(|e| AppError::Io(format!("Attachment task failed: {}", e)))?
    }
    #[cfg(not(feature = "proprietary"))]
    {
        let ext = crate::extensions::provider();
        ext.process_attachment(app_state, file_path)
    }
}

#[tauri::command]
pub async fn query_attachment_chunks(
    attachment_id: Option<String>,
    query: String,
    top_k: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::extensions::AttachmentChunk>, AppError> {
    let app_state = state.inner();
    let k = top_k.unwrap_or(4);
    #[cfg(feature = "proprietary")]
    {
        let store = std::sync::Arc::clone(&app_state.attachments);
        tokio::task::spawn_blocking(move || Ok(store.query_chunks(attachment_id, query, k)))
            .await
            .map_err(|e| AppError::Io(format!("Query task failed: {}", e)))?
    }
    #[cfg(not(feature = "proprietary"))]
    {
        let ext = crate::extensions::provider();
        ext.query_attachment_chunks(app_state, attachment_id, query, k)
    }
}

#[tauri::command]
// Frozen Tauri IPC signature; Tauri injects AppHandle/Window/State alongside command args.
#[allow(clippy::too_many_arguments)]
pub async fn execute_agent_tool(
    tool_name: String,
    args_json: String,
    sketch_dir: String,
    fqbn: Option<String>,
    cancel_key: Option<String>,
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<crate::extensions::ToolExecutionResult, AppError> {
    let active_cancel_key = cancel_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    let (cancel, _cancel_guard) = if let Some(ref key) = active_cancel_key {
        let (flag, notify) = state.agent_cancels.register(key);
        let cancel = ProcessCancel::from_flag(Arc::clone(&flag))
            .with_notify(notify)
            .with_shutdown(state.toolchain.shutdown_receiver());
        let guard = AgentCancelGuard::new(Arc::clone(&state.agent_cancels), key.clone(), flag);
        (cancel, Some(guard))
    } else {
        (
            ProcessCancel::none().with_shutdown(state.toolchain.shutdown_receiver()),
            None,
        )
    };
    crate::extensions::provider()
        .execute_agent_tool_with_cancel(
            crate::extensions::ToolExecContext {
                state: &state,
                sketch_dir: &sketch_dir,
                fqbn: fqbn.as_deref(),
                app: Some(&app),
                window_label: Some(window.label()),
            },
            &tool_name,
            &args_json,
            cancel,
        )
        .await
}

#[tauri::command]
pub async fn build_repair_context(
    sketch_dir: String,
    fqbn: Option<String>,
    raw_logs: String,
    max_tokens: Option<usize>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<crate::engine::agent_context::RepairContext, AppError> {
    let dir = std::path::PathBuf::from(sketch_dir);
    let cached_report = state
        .toolchain
        .get_compile_state(&dir)
        .map(|snapshot| snapshot.report)
        .or_else(|| state.toolchain.get_last_diagnostic_report(window.label()));
    tokio::task::spawn_blocking(move || {
        crate::engine::agent_context::build_repair_context_with_cached_report(
            &dir,
            fqbn.as_deref(),
            &raw_logs,
            cached_report.as_ref(),
            max_tokens,
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("Repair context task failed: {}", e)))
}

#[tauri::command]
pub async fn get_last_compile_state(
    sketch_dir: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<crate::engine::compile_state::CompileStateSnapshot>, AppError> {
    if sketch_dir.trim().is_empty() {
        return Ok(None);
    }
    let dir = std::path::PathBuf::from(sketch_dir);
    let toolchain = std::sync::Arc::clone(&state.toolchain);
    tokio::task::spawn_blocking(move || toolchain.get_compile_state(&dir))
        .await
        .map_err(|e| AppError::Io(format!("Compile state task failed: {}", e)))
}

#[tauri::command]
pub async fn clear_last_compile_state(
    sketch_dir: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    if sketch_dir.trim().is_empty() {
        return Ok(());
    }
    let dir = std::path::PathBuf::from(sketch_dir);
    let toolchain = std::sync::Arc::clone(&state.toolchain);
    tokio::task::spawn_blocking(move || toolchain.clear_compile_state(&dir))
        .await
        .map_err(|e| AppError::Io(format!("Compile state task failed: {}", e)))?
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn append_agent_trace_event(
    sketch_dir: String,
    event: crate::engine::agent_trace::AgentTraceEvent,
) -> Result<(), AppError> {
    let dir = std::path::PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || {
        crate::engine::agent_trace::append_trace_event(&dir, &event)
    })
    .await
    .map_err(|e| AppError::Io(format!("Append agent trace task failed: {}", e)))?
    .map_err(AppError::Io)
}

#[tauri::command]
pub async fn list_agent_traces(
    sketch_dir: String,
    limit: Option<usize>,
) -> Result<Vec<crate::engine::agent_trace::AgentTraceSummary>, AppError> {
    let dir = std::path::PathBuf::from(sketch_dir);
    let max_entries = limit.unwrap_or(50);
    tokio::task::spawn_blocking(move || crate::engine::agent_trace::list_traces(&dir, max_entries))
        .await
        .map_err(|e| AppError::Io(format!("List agent traces task failed: {}", e)))?
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn read_agent_trace(
    sketch_dir: String,
    run_id: String,
) -> Result<Vec<crate::engine::agent_trace::AgentTraceEvent>, AppError> {
    let dir = std::path::PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || crate::engine::agent_trace::read_trace(&dir, &run_id))
        .await
        .map_err(|e| AppError::Io(format!("Read agent trace task failed: {}", e)))?
        .map_err(AppError::Io)
}
