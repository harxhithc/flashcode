use crate::engine::error::AppError;
use crate::engine::process::ProcessCancel;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use tauri::AppHandle;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildEditionInfo {
    pub edition: String,
    pub proprietary_enabled: bool,
    pub features: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultEnvelope {
    pub ok: bool,
    pub summary: String,
    pub data: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecutionResult {
    pub tool_name: String,
    pub success: bool,
    pub output: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub envelope: Option<ToolResultEnvelope>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentChunk {
    pub id: String,
    pub attachment_id: String,
    pub file_name: String,
    pub page: Option<usize>,
    pub chunk_index: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessedAttachment {
    pub id: String,
    pub file_name: String,
    pub file_path: String,
    pub kind: String,
    pub size_bytes: u64,
    pub page_count: Option<usize>,
    pub chunk_count: usize,
    pub summary: String,
    pub inline_text: Option<String>,
    pub image_data_uri: Option<String>,
    pub mime_type: Option<String>,
}

/// Shared execution context passed into autonomous agent tools.
#[derive(Clone, Copy)]
pub struct ToolExecContext<'a> {
    pub state: &'a AppState,
    pub sketch_dir: &'a str,
    pub fqbn: Option<&'a str>,
    pub app: Option<&'a AppHandle>,
    pub window_label: Option<&'a str>,
}

/// Compile-time extension seam separating the Apache-2.0 core workbench from
/// proprietary capabilities (`proprietary` Cargo feature).
pub trait ExtensionProvider: Send + Sync {
    fn edition_info(&self) -> BuildEditionInfo;
    fn anthropic_tools_schema(&self) -> Vec<serde_json::Value>;
    fn openai_tools_schema(&self) -> Vec<serde_json::Value>;
    fn anthropic_tools_schema_for(&self, allowed: Option<&[String]>) -> Vec<serde_json::Value> {
        let _ = allowed;
        self.anthropic_tools_schema()
    }
    fn openai_tools_schema_for(&self, allowed: Option<&[String]>) -> Vec<serde_json::Value> {
        let _ = allowed;
        self.openai_tools_schema()
    }
    fn execute_agent_tool_with_cancel<'a>(
        &'a self,
        ctx: ToolExecContext<'a>,
        tool_name: &'a str,
        args_json: &'a str,
        cancel: ProcessCancel,
    ) -> BoxFuture<'a, Result<ToolExecutionResult, AppError>>;
    fn clear_attachments(&self, state: &AppState);
    fn remove_attachment(&self, state: &AppState, attachment_id: &str);
    fn process_attachment(
        &self,
        state: &AppState,
        file_path: String,
    ) -> Result<ProcessedAttachment, AppError>;
    fn query_attachment_chunks(
        &self,
        state: &AppState,
        attachment_id: Option<String>,
        query: String,
        top_k: usize,
    ) -> Result<Vec<AttachmentChunk>, AppError>;
}

#[cfg(not(feature = "proprietary"))]
struct CommunityExtensionProvider;

#[cfg(not(feature = "proprietary"))]
impl ExtensionProvider for CommunityExtensionProvider {
    fn edition_info(&self) -> BuildEditionInfo {
        BuildEditionInfo {
            edition: "community".to_string(),
            proprietary_enabled: false,
            features: Vec::new(),
        }
    }

    fn anthropic_tools_schema(&self) -> Vec<serde_json::Value> {
        Vec::new()
    }

    fn openai_tools_schema(&self) -> Vec<serde_json::Value> {
        Vec::new()
    }

    fn execute_agent_tool_with_cancel<'a>(
        &'a self,
        _ctx: ToolExecContext<'a>,
        _tool_name: &'a str,
        _args_json: &'a str,
        _cancel: ProcessCancel,
    ) -> BoxFuture<'a, Result<ToolExecutionResult, AppError>> {
        Box::pin(async {
            Err(AppError::FeatureUnavailable(
                "Autonomous agent tools require FlashCode Full Edition (--features proprietary)."
                    .to_string(),
            ))
        })
    }

    fn clear_attachments(&self, _state: &AppState) {}

    fn remove_attachment(&self, _state: &AppState, _attachment_id: &str) {}

    fn process_attachment(
        &self,
        _state: &AppState,
        _file_path: String,
    ) -> Result<ProcessedAttachment, AppError> {
        Err(AppError::FeatureUnavailable(
            "Datasheet attachment indexing requires FlashCode Full Edition (--features proprietary)."
                .to_string(),
        ))
    }

    fn query_attachment_chunks(
        &self,
        _state: &AppState,
        _attachment_id: Option<String>,
        _query: String,
        _top_k: usize,
    ) -> Result<Vec<AttachmentChunk>, AppError> {
        Err(AppError::FeatureUnavailable(
            "Datasheet RAG queries require FlashCode Full Edition (--features proprietary)."
                .to_string(),
        ))
    }
}

#[cfg(feature = "proprietary")]
struct ProprietaryExtensionProvider;

#[cfg(feature = "proprietary")]
impl ExtensionProvider for ProprietaryExtensionProvider {
    fn edition_info(&self) -> BuildEditionInfo {
        BuildEditionInfo {
            edition: "full".to_string(),
            proprietary_enabled: true,
            features: vec!["agent_tools".to_string(), "datasheet_rag".to_string()],
        }
    }

    fn anthropic_tools_schema(&self) -> Vec<serde_json::Value> {
        crate::engine::agent_tools::anthropic_tools_schema()
    }

    fn openai_tools_schema(&self) -> Vec<serde_json::Value> {
        crate::engine::agent_tools::openai_tools_schema()
    }

    fn anthropic_tools_schema_for(&self, allowed: Option<&[String]>) -> Vec<serde_json::Value> {
        crate::engine::agent_tools::schemas::anthropic_tools_schema_for(allowed)
    }

    fn openai_tools_schema_for(&self, allowed: Option<&[String]>) -> Vec<serde_json::Value> {
        crate::engine::agent_tools::schemas::openai_tools_schema_for(allowed)
    }

    fn execute_agent_tool_with_cancel<'a>(
        &'a self,
        ctx: ToolExecContext<'a>,
        tool_name: &'a str,
        args_json: &'a str,
        cancel: ProcessCancel,
    ) -> BoxFuture<'a, Result<ToolExecutionResult, AppError>> {
        Box::pin(async move {
            crate::engine::agent_tools::execute_agent_tool_with_cancel(
                ctx, tool_name, args_json, cancel,
            )
            .await
            .map_err(|msg| {
                if msg.starts_with("Hardware safety guardrail:") {
                    AppError::PolicyBlocked(msg)
                } else {
                    AppError::InvalidInput(msg)
                }
            })
        })
    }

    fn clear_attachments(&self, state: &AppState) {
        state.attachments.clear();
    }

    fn remove_attachment(&self, state: &AppState, attachment_id: &str) {
        state.attachments.remove_document(attachment_id);
    }

    fn process_attachment(
        &self,
        state: &AppState,
        file_path: String,
    ) -> Result<ProcessedAttachment, AppError> {
        state.attachments.process_attachment(file_path)
    }

    fn query_attachment_chunks(
        &self,
        state: &AppState,
        attachment_id: Option<String>,
        query: String,
        top_k: usize,
    ) -> Result<Vec<AttachmentChunk>, AppError> {
        Ok(state.attachments.query_chunks(attachment_id, query, top_k))
    }
}

/// Returns the statically selected compile-time extension provider.
pub fn provider() -> &'static dyn ExtensionProvider {
    #[cfg(not(feature = "proprietary"))]
    {
        &CommunityExtensionProvider
    }
    #[cfg(feature = "proprietary")]
    {
        &ProprietaryExtensionProvider
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "proprietary"))]
    #[test]
    fn community_edition_disables_proprietary_capabilities_cleanly() {
        let p = provider();
        let info = p.edition_info();
        assert_eq!(info.edition, "community");
        assert!(!info.proprietary_enabled);
        assert!(info.features.is_empty());
        assert!(p.openai_tools_schema().is_empty());
        let st = AppState::new();
        assert!(matches!(
            p.process_attachment(&st, "/tmp/test.pdf".to_string()),
            Err(AppError::FeatureUnavailable(_))
        ));
    }

    #[cfg(feature = "proprietary")]
    #[test]
    fn full_edition_exposes_proprietary_capabilities() {
        let p = provider();
        let info = p.edition_info();
        assert_eq!(info.edition, "full");
        assert!(info.proprietary_enabled);
        assert!(info.features.contains(&"agent_tools".to_string()));
        assert!(info.features.contains(&"datasheet_rag".to_string()));
        assert_eq!(p.openai_tools_schema().len(), 19);
    }
}
