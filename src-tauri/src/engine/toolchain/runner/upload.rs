use crate::engine::perf_trace;
use crate::engine::platform::resolve_python_for_ota;
use crate::engine::process::{ProcessCancel, ProcessSpec};
use crate::engine::toolchain::{emit_upload_progress, sketch_layout, BuildResult, ToolchainEngine};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub struct UploadRequest<'a> {
    pub sketch_path: &'a Path,
    pub fqbn: &'a str,
    pub port: &'a str,
    pub upload_speed: Option<&'a str>,
    pub ota_password: Option<&'a str>,
    pub app: Option<&'a AppHandle>,
    pub window_label: Option<&'a str>,
}

impl ToolchainEngine {
    pub(super) fn build_serial_upload_args(
        port: &str,
        fqbn: &str,
        sketch_path: &Path,
        build_dir: &Path,
        explicit_speed: Option<&str>,
    ) -> Vec<String> {
        let mut args = vec![
            "upload".to_string(),
            "-v".to_string(),
            "-p".to_string(),
            port.to_string(),
            "--fqbn".to_string(),
            fqbn.to_string(),
            sketch_path.to_string_lossy().to_string(),
            "--build-path".to_string(),
            build_dir.to_string_lossy().to_string(),
            "--no-color".to_string(),
        ];

        if let Some(spd) = explicit_speed {
            if !spd.is_empty() && spd != "auto" {
                args.push("--upload-property".to_string());
                args.push(format!("upload.speed={}", spd));
            }
        }

        args
    }

    async fn run_single_upload(
        &self,
        req: &UploadRequest<'_>,
        build_dir: &Path,
        explicit_speed: Option<&str>,
        cancel: ProcessCancel,
        path_remaps: &[(String, String)],
    ) -> Result<(bool, String, String), String> {
        let mut spec =
            ProcessSpec::arduino_cli(&self.arduino_cli_path).timeout(Duration::from_secs(600));
        if let Some(ota_target) = crate::engine::ota::parse_ota_target(req.port) {
            let gov = crate::engine::policy::load_governance_policy();
            crate::engine::ota::validate_ota_target_policy(ota_target.ip, gov.air_gapped_mode)?;

            let ip_str = ota_target.ip.to_string();
            let resolved_pwd = match req.ota_password.filter(|p| !p.is_empty()) {
                Some(p) => Some(p.to_string()),
                None => crate::engine::ota::get_ota_password(&ip_str).ok().flatten(),
            };

            if let (Some(espota_py), Some(firmware_bin)) = (
                Self::find_espota_script(req.fqbn),
                Self::find_firmware_bin(build_dir),
            ) {
                let default_port = if req.fqbn.to_lowercase().contains("esp8266") {
                    8266
                } else {
                    3232
                };
                let ota_port = ota_target.port.unwrap_or(default_port);

                let (python_bin, python_prefix_args) = resolve_python_for_ota();

                let mut ota_spec = ProcessSpec::new(&python_bin)
                    .timeout(Duration::from_secs(300))
                    .args(&python_prefix_args)
                    .arg(&espota_py)
                    .arg("-i")
                    .arg(&ip_str)
                    .arg("-p")
                    .arg(ota_port.to_string())
                    .arg("-f")
                    .arg(&firmware_bin)
                    .args(["-r", "-d", "-t", "20"]);

                if let Some(local_ip) = Self::resolve_local_ip_for_target(ota_target.ip, ota_port) {
                    ota_spec = ota_spec.args(["-I", &local_ip]);
                }

                if let Some(ref pwd) = resolved_pwd {
                    ota_spec = ota_spec.args(["-a", pwd]);
                }

                emit_upload_progress(
                    req.app,
                    req.window_label,
                    "upload",
                    "info",
                    &format!(
                        "[OTA] Pushing {} to {}:{} via espota...",
                        firmware_bin
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("firmware.bin"),
                        ip_str,
                        ota_port
                    ),
                );

                let secrets_vec: Vec<&str> = resolved_pwd.iter().map(String::as_str).collect();
                return Self::run_streaming_command_with_redaction(
                    ota_spec,
                    cancel,
                    req.app,
                    req.window_label,
                    "upload",
                    "OTA upload command failed",
                    &secrets_vec,
                    path_remaps,
                )
                .await;
            }

            spec = spec
                .arg("upload")
                .arg("-v")
                .arg("-p")
                .arg(&ip_str)
                .args(["--protocol", "network", "--fqbn"])
                .arg(req.fqbn)
                .arg(req.sketch_path)
                .arg("--build-path")
                .arg(build_dir)
                .arg("--no-color");

            let secrets_vec: Vec<&str> = resolved_pwd.iter().map(String::as_str).collect();
            if let Some(ref pwd) = resolved_pwd {
                spec = spec.args(["--upload-field", &format!("password={}", pwd)]);
            }
            return Self::run_streaming_command_with_redaction(
                spec,
                cancel,
                req.app,
                req.window_label,
                "upload",
                "Upload command failed",
                &secrets_vec,
                path_remaps,
            )
            .await;
        } else {
            let args = Self::build_serial_upload_args(
                req.port,
                req.fqbn,
                req.sketch_path,
                build_dir,
                explicit_speed,
            );
            spec = spec.args(&args);
        }

        Self::run_streaming_command_with_redaction(
            spec,
            cancel,
            req.app,
            req.window_label,
            "upload",
            "Upload command failed",
            &[],
            path_remaps,
        )
        .await
    }

    /// Upload a sketch to the microcontroller via selected serial port or OTA target with auto-retry and diagnostics
    pub async fn upload(&self, req: UploadRequest<'_>) -> Result<BuildResult, String> {
        self.upload_with_cancel(req, ProcessCancel::none()).await
    }

    /// Upload a sketch with an explicit `ProcessCancel` token.
    pub async fn upload_with_cancel(
        &self,
        req: UploadRequest<'_>,
        cancel: ProcessCancel,
    ) -> Result<BuildResult, String> {
        self.upload_with_cancel_and_layout(req, cancel, None, None)
            .await
    }

    /// Upload a sketch, optionally reusing a `SketchLayout` already prepared during compile.
    pub(crate) async fn upload_with_cancel_and_layout(
        &self,
        req: UploadRequest<'_>,
        cancel: ProcessCancel,
        prepared_layout: Option<&sketch_layout::SketchLayout>,
        state_key_path: Option<&Path>,
    ) -> Result<BuildResult, String> {
        let start = Instant::now();
        if cancel.is_cancelled() {
            return Err("Operation cancelled by user.".to_string());
        }
        let build_dir = Self::get_build_dir(state_key_path.unwrap_or(req.sketch_path), req.fqbn);
        let explicit_speed = req.upload_speed.filter(|s| !s.is_empty() && *s != "auto");
        let is_ota = crate::engine::ota::is_ota_port(req.port);
        let fqbn_lower = req.fqbn.to_lowercase();
        let owned_layout;
        let layout = if let Some(prepared) = prepared_layout {
            perf_trace::event("upload.layout_prepare", "upload", json!({ "reused": true }));
            prepared
        } else {
            if Self::sanitize_stale_sketch_profile(req.sketch_path, req.fqbn) {
                if let Some(a) = req.app {
                    let _ = a.emit(
                        "compiler-log",
                        "[Compiler] Removed stale sketch.yaml profile that did not match the selected board.",
                    );
                }
            }
            perf_trace::event(
                "upload.layout_prepare",
                "upload",
                json!({ "reused": false }),
            );
            owned_layout = sketch_layout::prepare(req.sketch_path)?;
            if let Err(err_msg) =
                crate::engine::ota::validate_ota_partition_scheme(req.port, req.fqbn)
            {
                emit_upload_progress(req.app, req.window_label, "upload", "error", &err_msg);
                return Ok(BuildResult {
                    success: false,
                    elapsed_ms: start.elapsed().as_millis(),
                    stdout: String::new(),
                    stderr: err_msg,
                    ccache_used: false,
                    cached_build: false,
                });
            }
            &owned_layout
        };
        if cancel.is_cancelled() {
            return Err("Operation cancelled by user.".to_string());
        }
        let upload_req = UploadRequest {
            sketch_path: &layout.compile_dir,
            ..req
        };

        let (mut success, mut stdout, mut stderr) = self
            .run_single_upload(
                &upload_req,
                &build_dir,
                explicit_speed,
                cancel.clone(),
                &layout.remaps,
            )
            .await?;
        if !layout.remaps.is_empty() {
            stdout = layout.remap_output(&stdout);
            stderr = layout.remap_output(&stderr);
        }

        let is_esp = fqbn_lower.contains("esp32") || fqbn_lower.contains("esp8266");
        let combined_lower = format!("{}\n{}", stdout, stderr).to_lowercase();

        // ESP32/ESP8266 packet sync timeout automatic fallback to 115200 baud (USB serial only)
        let is_packet_timeout = combined_lower.contains("timed out waiting for packet header")
            || combined_lower.contains("failed to connect to esp")
            || combined_lower.contains("no serial data received")
            || combined_lower.contains("packet content transfer error");

        if !is_ota && !success && is_esp && is_packet_timeout && explicit_speed != Some("115200") {
            let msg =
                "[Uploader] High baud rate timed out; retrying upload at fail-safe 115200 baud...";
            emit_upload_progress(req.app, req.window_label, "upload", "warning", msg);
            tokio::select! {
                _ = tokio::time::sleep(tokio::time::Duration::from_millis(800)) => {}
                _ = crate::engine::toolchain::install_queue::wait_cancelled(&cancel) => {
                    return Err("Operation cancelled by user.".to_string());
                }
            }

            let (retry_ok, retry_out, retry_err) = self
                .run_single_upload(
                    &upload_req,
                    &build_dir,
                    Some("115200"),
                    cancel,
                    &layout.remaps,
                )
                .await?;
            success = retry_ok;
            if layout.remaps.is_empty() {
                stdout.push_str(&retry_out);
                stderr.push_str(&retry_err);
            } else {
                stdout.push_str(&layout.remap_output(&retry_out));
                stderr.push_str(&layout.remap_output(&retry_err));
            }
        }

        if !success {
            if let Some(h) =
                Self::match_upload_diagnostic(&fqbn_lower, is_ota, req.port, &stdout, &stderr)
            {
                emit_upload_progress(req.app, req.window_label, "upload", "warning", &h);
                stderr.push('\n');
                stderr.push_str(&h);
            }
        }

        Ok(BuildResult {
            success,
            elapsed_ms: start.elapsed().as_millis(),
            stdout,
            stderr,
            ccache_used: false,
            cached_build: false,
        })
    }
}
