mod capabilities;
mod error_translation;
mod local_error_handling;
mod local_models_quirks;
mod payload_provider_options;
mod payload_serialization;
mod provider_matrix;
mod retry_timeout_errors;
mod streaming_sse;
mod transcript_harmony;
mod validation;

use super::{AiChatMessage, AiToolCall};
use std::net::SocketAddr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

pub(super) fn msg(role: &str, content: impl Into<String>) -> AiChatMessage {
    AiChatMessage {
        role: role.into(),
        content: content.into(),
        images: None,
        tool_calls: None,
        tool_call_id: None,
        tool_name: None,
    }
}

pub(super) fn tool_call_msg(tool_calls: Vec<AiToolCall>) -> AiChatMessage {
    AiChatMessage {
        role: "assistant".into(),
        content: String::new(),
        images: None,
        tool_calls: Some(tool_calls),
        tool_call_id: None,
        tool_name: None,
    }
}

pub(super) fn tool_result_msg(
    call_id: &str,
    content: impl Into<String>,
    tool_name: Option<&str>,
) -> AiChatMessage {
    AiChatMessage {
        role: "tool".into(),
        content: content.into(),
        images: None,
        tool_calls: None,
        tool_call_id: Some(call_id.into()),
        tool_name: tool_name.map(Into::into),
    }
}

pub(super) fn local_client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

pub(super) async fn read_http_json_body(socket: &mut TcpStream) -> Option<serde_json::Value> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut expected_len = None;
    let mut header_end = None;
    loop {
        let n = socket.read(&mut chunk).await.unwrap();
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let headers = String::from_utf8_lossy(&buf[..pos]);
                for line in headers.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            expected_len = v.trim().parse::<usize>().ok();
                        }
                    }
                }
            }
        }
        if let (Some(hend), Some(clen)) = (header_end, expected_len) {
            if buf.len() >= hend + clen {
                return serde_json::from_slice::<serde_json::Value>(&buf[hend..hend + clen]).ok();
            }
        }
    }
}

pub(super) async fn write_http_response(
    socket: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &str,
) {
    let http = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(http.as_bytes()).await.unwrap();
}

pub(super) async fn spawn_mock_http_once(
    status: &'static str,
    content_type: &'static str,
    body: &'static str,
) -> (SocketAddr, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        // Drain full request headers/body before responding so Windows Winsock never sends TCP RST.
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut header_end = None;
        let mut content_len = 0usize;
        while let Ok(n) = socket.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let headers = String::from_utf8_lossy(&buf[..pos]);
                    for line in headers.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(hend) = header_end {
                if buf.len() >= hend + content_len {
                    break;
                }
            }
        }
        write_http_response(&mut socket, status, content_type, body).await;
        let _ = socket.shutdown().await;
    });
    (addr, server)
}
