use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;

/// Encodes a JSON-RPC payload with the standard LSP `Content-Length` header.
pub fn encode_lsp_frame(payload: &str) -> Vec<u8> {
    let header = format!("Content-Length: {}\r\n\r\n", payload.len());
    let mut bytes = Vec::with_capacity(header.len() + payload.len());
    bytes.extend_from_slice(header.as_bytes());
    bytes.extend_from_slice(payload.as_bytes());
    bytes
}

/// Extracts `Content-Length` from an LSP header line (case-insensitive).
pub fn parse_content_length(header_line: &str) -> Option<usize> {
    let (name, value) = header_line.split_once(':')?;
    if name.trim().eq_ignore_ascii_case("content-length") {
        value.trim().parse::<usize>().ok()
    } else {
        None
    }
}

fn search_clangd_recursive(dir: &Path, candidates: &[&str], depth: usize) -> Option<PathBuf> {
    if depth > 5 || !dir.is_dir() {
        return None;
    }
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_file() {
            if path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| candidates.contains(&n))
            {
                return Some(path);
            }
        } else if ft.is_dir() {
            if let Some(found) = search_clangd_recursive(&path, candidates, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

/// Locates `clangd` (or versioned `clangd-*` on Linux) on `PATH` or common toolchain directories.
pub fn find_clangd_binary() -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(windows) {
        &["clangd.exe"]
    } else {
        &[
            "clangd",
            "clangd-20",
            "clangd-19",
            "clangd-18",
            "clangd-17",
            "clangd-16",
            "clangd-15",
            "clangd-14",
        ]
    };

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in candidates {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let home = crate::engine::platform::resolve_home_dir();
    let mut extra_dirs = crate::engine::platform::resolve_sidecar_dirs();
    extra_dirs.push(PathBuf::from(&home).join(".local").join("bin"));
    #[cfg(windows)]
    {
        extra_dirs.push(PathBuf::from(&home).join("scoop").join("shims"));
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            extra_dirs.push(
                PathBuf::from(local)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
            );
        }
        if let Ok(pd) = std::env::var("ProgramData") {
            extra_dirs.push(PathBuf::from(pd).join("chocolatey").join("bin"));
        }
        if let Ok(pf) = std::env::var("ProgramFiles") {
            extra_dirs.push(PathBuf::from(pf).join("LLVM").join("bin"));
        }
        if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
            extra_dirs.push(PathBuf::from(pf86).join("LLVM").join("bin"));
        }
        extra_dirs.push(PathBuf::from(r"C:\Program Files\LLVM\bin"));
    }
    #[cfg(not(windows))]
    {
        extra_dirs.push(PathBuf::from("/usr/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
    }

    for dir in extra_dirs {
        for name in candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    for data_dir in crate::engine::platform::resolve_arduino_data_dirs() {
        let packages_dir = data_dir.join("packages");
        if let Ok(vendors) = std::fs::read_dir(&packages_dir) {
            for vendor in vendors.flatten() {
                let tools_dir = vendor.path().join("tools");
                if let Some(found) = search_clangd_recursive(&tools_dir, candidates, 0) {
                    return Some(found);
                }
            }
        }
    }

    None
}

fn kill_lsp_child_tree(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
    }
    #[cfg(windows)]
    if let Some(pid) = child.id() {
        crate::engine::platform::kill_process_tree_win(pid);
    }
    let _ = child.start_kill();
}

struct LspSession {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
}

impl Drop for LspSession {
    fn drop(&mut self) {
        kill_lsp_child_tree(&mut self.child);
    }
}

pub struct LspManager {
    sessions: Mutex<HashMap<String, LspSession>>,
}

impl LspManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub async fn start(
        &self,
        window_label: &str,
        workspace_dir: &str,
        compile_commands_dir: Option<&str>,
        app: AppHandle,
    ) -> Result<bool, String> {
        self.stop(window_label).await?;

        let Some(clangd_path) = find_clangd_binary() else {
            return Ok(false);
        };

        let mut cmd = crate::engine::platform::bg_tokio_command(&clangd_path);
        cmd.arg("--background-index")
            .arg("--clang-tidy=false")
            .arg("--header-insertion=never");

        let ws_path = Path::new(workspace_dir);
        let db_dir = compile_commands_dir
            .map(str::trim)
            .filter(|dir| !dir.is_empty() && Path::new(dir).is_dir());
        if let Some(dir) = db_dir {
            cmd.arg(format!("--compile-commands-dir={}", dir));
        } else if !workspace_dir.trim().is_empty() && ws_path.exists() {
            cmd.arg(format!("--compile-commands-dir={}", workspace_dir));
        }
        if !workspace_dir.trim().is_empty() && ws_path.exists() {
            cmd.current_dir(ws_path);
        }

        cmd.kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn clangd ({}): {}", clangd_path.display(), e))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to capture clangd stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture clangd stdout".to_string())?;

        let event_name = format!("lsp-message-{}", window_label);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();

            loop {
                let mut content_length: Option<usize> = None;
                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) => return, // EOF
                        Ok(_) => {
                            let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                            if trimmed.is_empty() {
                                break;
                            }
                            if let Some(len) = parse_content_length(trimmed) {
                                content_length = Some(len);
                            }
                        }
                        Err(_) => return,
                    }
                }

                if let Some(len) = content_length {
                    if len == 0 || len > 32 * 1024 * 1024 {
                        continue;
                    }
                    let mut body = vec![0u8; len];
                    if reader.read_exact(&mut body).await.is_err() {
                        return;
                    }
                    if let Ok(payload) = String::from_utf8(body) {
                        let _ = app.emit(&event_name, payload);
                    }
                }
            }
        });

        let mut sessions = self.sessions.lock().await;
        sessions.insert(
            window_label.to_string(),
            LspSession {
                child,
                stdin: Arc::new(Mutex::new(stdin)),
            },
        );

        Ok(true)
    }

    pub async fn send_message(
        &self,
        window_label: &str,
        json_rpc_payload: &str,
    ) -> Result<(), String> {
        let stdin_arc = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(window_label)
                .map(|s| Arc::clone(&s.stdin))
                .ok_or_else(|| format!("No active clangd session for window '{}'", window_label))?
        };

        let frame = encode_lsp_frame(json_rpc_payload);
        let mut stdin = stdin_arc.lock().await;
        stdin
            .write_all(&frame)
            .await
            .map_err(|e| format!("Failed to write to clangd stdin: {}", e))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("Failed to flush clangd stdin: {}", e))?;
        Ok(())
    }

    pub async fn stop(&self, window_label: &str) -> Result<(), String> {
        let existing = {
            let mut sessions = self.sessions.lock().await;
            sessions.remove(window_label)
        };
        if let Some(mut session) = existing {
            kill_lsp_child_tree(&mut session.child);
            let _ = session.child.wait().await;
        }
        Ok(())
    }

    pub async fn stop_all(&self) {
        let all: Vec<_> = {
            let mut sessions = self.sessions.lock().await;
            sessions.drain().map(|(_, v)| v).collect()
        };
        for mut session in all {
            kill_lsp_child_tree(&mut session.child);
            let _ = session.child.wait().await;
        }
    }
}

impl Default for LspManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_lsp_content_length_frame_accurately() {
        let payload = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#;
        let frame = encode_lsp_frame(payload);
        let expected = format!("Content-Length: {}\r\n\r\n{}", payload.len(), payload);
        assert_eq!(frame, expected.as_bytes());
    }

    #[test]
    fn parses_content_length_header_case_insensitively() {
        assert_eq!(parse_content_length("Content-Length: 142"), Some(142));
        assert_eq!(parse_content_length("content-length: 64"), Some(64));
        assert_eq!(
            parse_content_length("Content-Type: application/vscode-jsonrpc"),
            None
        );
        assert_eq!(parse_content_length("Content-Length: invalid"), None);
    }

    #[test]
    fn frames_roundtrip_multiple_json_rpc_messages() {
        let p1 = r#"{"jsonrpc":"2.0","id":1,"result":{}}"#;
        let p2 = r#"{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{}}"#;
        let mut combined = encode_lsp_frame(p1);
        combined.extend_from_slice(&encode_lsp_frame(p2));

        let text = String::from_utf8(combined).unwrap();
        let first_sep = text.find("\r\n\r\n").unwrap();
        let len1 = parse_content_length(&text[..first_sep]).unwrap();
        let body1_start = first_sep + 4;
        assert_eq!(&text[body1_start..body1_start + len1], p1);

        let rest = &text[body1_start + len1..];
        let second_sep = rest.find("\r\n\r\n").unwrap();
        let len2 = parse_content_length(&rest[..second_sep]).unwrap();
        let body2_start = second_sep + 4;
        assert_eq!(&rest[body2_start..body2_start + len2], p2);
    }
}
