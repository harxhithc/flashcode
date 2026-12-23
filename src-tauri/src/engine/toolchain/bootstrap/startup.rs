use super::managed_config::ensure_managed_arduino_config;
use super::starter_libs::seed_starter_libraries;
use super::starter_libs_marker_path;
use crate::engine::http::load_policy_async;
use crate::engine::perf_trace;
use crate::engine::platform::is_arduino_cli_available;
use crate::engine::toolchain::install_queue;
use crate::engine::toolchain::state::ToolchainRuntimeState;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;

struct StarterLibsActiveGuard(Arc<ToolchainRuntimeState>);

impl Drop for StarterLibsActiveGuard {
    fn drop(&mut self) {
        self.0.set_starter_libs_active(false);
    }
}

/// Runs on startup: initializes managed config, defers starter-library seeding off first paint,
/// and marks any interrupted install-queue jobs paused so downloads never auto-start at boot.
pub async fn bootstrap_on_startup(state: Arc<ToolchainRuntimeState>, app: AppHandle) {
    let cfg_t0 = perf_trace::now();
    let cfg_res = tokio::task::spawn_blocking(ensure_managed_arduino_config).await;
    state.mark_config_ready();
    perf_trace::finish(
        cfg_t0,
        "bootstrap.managed_config",
        "startup",
        json!({ "ok": matches!(cfg_res, Ok(Ok(_))) }),
    );

    if starter_libs_marker_path().is_file() {
        perf_trace::event(
            "bootstrap.starter_libs",
            "startup",
            json!({ "seeded": false, "skipped": true }),
        );
    } else {
        state.set_starter_libs_active(true);
        let state_for_seed = Arc::clone(&state);
        let app_for_seed = app.clone();
        tokio::spawn(async move {
            let _guard = StarterLibsActiveGuard(Arc::clone(&state_for_seed));
            state_for_seed
                .wait_for_ui_shell_ready(Duration::from_millis(1500))
                .await;
            let seed_t0 = perf_trace::now();
            let seed_res =
                tokio::task::spawn_blocking(move || seed_starter_libraries(Some(&app_for_seed)))
                    .await;
            perf_trace::finish(
                seed_t0,
                "bootstrap.starter_libs",
                "startup",
                json!({ "seeded": matches!(seed_res, Ok(Ok(true))), "deferred": true }),
            );
        });
    }

    if !is_arduino_cli_available() || load_policy_async().await.air_gapped_mode {
        return;
    }

    let queue_t0 = perf_trace::now();
    install_queue::pause_pending_jobs_on_startup(&state, Some(&app)).await;
    perf_trace::finish(
        queue_t0,
        "bootstrap.pause_queue",
        "startup",
        serde_json::Value::Null,
    );
}
