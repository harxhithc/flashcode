pub mod commands;
pub mod engine;
pub mod extensions;
pub mod state;

use commands::fs::{
    create_sketchbook_sketch, get_adjacent_sketch_files, get_sketchbook_sketches, open_file_dialog,
    pick_attachment_paths, read_file_content, save_as_dialog, write_file_content,
};
use commands::git::{
    git_add_remote, git_checkout_branch, git_commit, git_commit_graph, git_create_checkpoint,
    git_discard_file, git_ensure_gitignore, git_fetch, git_file_diff, git_init_repo,
    git_list_branches, git_publish_branch, git_publish_to_github, git_pull, git_push,
    git_repo_info, git_restore_checkpoint, git_stage_files, git_staged_diff_text, git_stash_pop,
    git_stash_push, git_status, git_sync, git_unstage_files, git_watch_workspace,
    github_get_session, github_has_gh_cli, github_import_gh_cli, github_login_with_token,
    github_logout,
};
use commands::{
    add_manual_ota_device, ai_chat_request, ai_list_models, ai_resolve_active_model_profile,
    ai_test_connection, ai_translate_error, append_agent_trace_event, build_repair_context,
    cancel_agent_request, cancel_compile, cancel_core_install, clear_agent_attachments,
    clear_last_compile_state, compile_sketch, create_new_window, decode_backtrace, delete_api_key,
    delete_download, detect_serial_ports, discover_ota_devices, execute_agent_tool, focus_window,
    generate_compile_commands, get_api_key, get_board_options, get_build_edition,
    get_default_boards, get_firmware_memory_report, get_governance_policy, get_has_ota_password,
    get_installed_libraries_detailed, get_last_build_artifact, get_last_compile_state,
    get_port_lock_statuses, get_toolchain_status, get_uninstall_manifest, get_updater_capabilities,
    install_library, install_library_git, install_library_zip, install_or_update_core,
    list_agent_traces, list_board_cores, list_configured_providers, list_downloads,
    lsp_send_message, lsp_start, lsp_stop, manage_additional_board_urls, pause_download,
    perform_full_uninstall, process_agent_attachment, provision_starter_core, pulse_board_reset,
    query_attachment_chunks, read_agent_trace, remove_agent_attachment, reset_target_board,
    resume_download, scan_missing_libraries, scan_sketch_pins, search_libraries, send_serial_data,
    set_air_gapped_mode, set_api_key, set_ota_password, set_serial_dtr, set_serial_rts,
    start_serial_monitor, stop_serial_monitor, transfer_port_lock, uninstall_library,
    updater_check, updater_discard_staged, updater_download, updater_install, upload_sketch,
};

use tauri::{Listener, Manager};

/// Decode an embedded 128x128 PNG window icon (safe for X11 _NET_WM_ICON limits)
/// so Linux/X11 and Windows windows display a crisp taskbar and titlebar icon.
pub fn app_window_icon() -> Option<tauri::image::Image<'static>> {
    tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))
        .or_else(|_| tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")))
        .ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let policy = crate::engine::policy::load_governance_policy();
    let app_state = state::AppState::new();
    let updater_plugin_enabled = !policy.disable_auto_update && !policy.air_gapped_mode;
    app_state
        .updater
        .set_plugin_registered(updater_plugin_enabled);
    let mut builder = tauri::Builder::default()
        .manage(app_state)
        .setup(|app| {
            crate::engine::perf_trace::event("app.setup_start", "startup", serde_json::Value::Null);
            if let (Some(win), Some(icon)) = (app.get_webview_window("main"), app_window_icon()) {
                let _ = win.set_icon(icon);
            }
            let app_handle = app.handle().clone();
            let st = app.state::<state::AppState>();
            let toolchain_state = std::sync::Arc::clone(&st.toolchain);
            let toolchain_for_ready = std::sync::Arc::clone(&st.toolchain);
            engine::serial::port_watch::spawn_port_watcher(
                app_handle.clone(),
                st.toolchain.shutdown_receiver(),
            );
            // Register synchronously before setup returns so early ui-shell-ready emits are never missed.
            app.once("ui-shell-ready", move |_| {
                toolchain_for_ready.mark_ui_shell_ready();
            });
            tauri::async_runtime::spawn(async move {
                crate::engine::toolchain::bootstrap::bootstrap_on_startup(
                    toolchain_state,
                    app_handle,
                )
                .await;
            });
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init());

    if updater_plugin_enabled {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    #[cfg(all(debug_assertions, feature = "e2e-wdio"))]
    {
        builder = builder
            .plugin(tauri_plugin_wdio::init())
            .plugin(tauri_plugin_wdio_webdriver::init());
    }

    match builder
        .invoke_handler(tauri::generate_handler![
            read_file_content,
            write_file_content,
            open_file_dialog,
            save_as_dialog,
            get_adjacent_sketch_files,
            get_sketchbook_sketches,
            create_sketchbook_sketch,
            pick_attachment_paths,
            process_agent_attachment,
            query_attachment_chunks,
            remove_agent_attachment,
            clear_agent_attachments,
            get_default_boards,
            get_board_options,
            detect_serial_ports,
            compile_sketch,
            cancel_compile,
            upload_sketch,
            ai_translate_error,
            start_serial_monitor,
            stop_serial_monitor,
            send_serial_data,
            reset_target_board,
            set_serial_dtr,
            set_serial_rts,
            pulse_board_reset,
            create_new_window,
            focus_window,
            get_port_lock_statuses,
            transfer_port_lock,
            get_build_edition,
            set_api_key,
            get_api_key,
            delete_api_key,
            list_configured_providers,
            generate_compile_commands,
            lsp_start,
            lsp_send_message,
            lsp_stop,
            decode_backtrace,
            get_last_build_artifact,
            get_firmware_memory_report,
            get_governance_policy,
            set_air_gapped_mode,
            ai_chat_request,
            ai_resolve_active_model_profile,
            ai_test_connection,
            ai_list_models,
            cancel_agent_request,
            list_board_cores,
            install_or_update_core,
            cancel_core_install,
            list_downloads,
            pause_download,
            resume_download,
            delete_download,
            manage_additional_board_urls,
            get_uninstall_manifest,
            get_updater_capabilities,
            updater_check,
            updater_download,
            updater_install,
            updater_discard_staged,
            perform_full_uninstall,
            scan_missing_libraries,
            get_installed_libraries_detailed,
            search_libraries,
            install_library,
            uninstall_library,
            install_library_zip,
            install_library_git,
            execute_agent_tool,
            build_repair_context,
            get_last_compile_state,
            clear_last_compile_state,
            append_agent_trace_event,
            list_agent_traces,
            read_agent_trace,
            scan_sketch_pins,
            discover_ota_devices,
            add_manual_ota_device,
            set_ota_password,
            get_has_ota_password,
            get_toolchain_status,
            provision_starter_core,
            git_watch_workspace,
            git_repo_info,
            git_init_repo,
            git_ensure_gitignore,
            git_status,
            git_stage_files,
            git_unstage_files,
            git_discard_file,
            git_file_diff,
            git_staged_diff_text,
            git_commit,
            git_list_branches,
            git_checkout_branch,
            git_pull,
            git_push,
            git_publish_branch,
            git_publish_to_github,
            git_add_remote,
            git_fetch,
            git_sync,
            git_stash_push,
            git_stash_pop,
            git_commit_graph,
            git_create_checkpoint,
            git_restore_checkpoint,
            github_login_with_token,
            github_import_gh_cli,
            github_get_session,
            github_logout,
            github_has_gh_cli,
        ])
        .build(tauri::generate_context!())
    {
        Ok(app) => {
            app.run(|app_handle, event| match event {
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::Destroyed,
                    ..
                } => {
                    let st = app_handle.state::<state::AppState>();
                    tauri::async_runtime::block_on(async {
                        st.toolchain.cancel_build(Some(&label));
                        st.git_watcher.unwatch_window(&label).await;
                        st.serial.stop(None, Some(&label)).await;
                    });
                }
                tauri::RunEvent::Exit => {
                    let st = app_handle.state::<state::AppState>();
                    tauri::async_runtime::block_on(st.shutdown());
                }
                _ => {}
            });
        }
        Err(err) => {
            eprintln!("Fatal error running FlashCode application: {}", err);
            std::process::exit(1);
        }
    }
}
