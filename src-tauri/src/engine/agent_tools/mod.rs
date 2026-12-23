// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

mod dispatch;
mod envelope;
mod handlers;
pub mod schemas;

#[cfg(test)]
mod tests;

use crate::engine::memory_analyzer::MemoryReport;
pub use crate::extensions::{ToolExecutionResult, ToolResultEnvelope};
pub use dispatch::{execute_agent_tool_with_cancel, execute_agent_tool_with_context};
pub use envelope::build_tool_result_envelope;
pub use schemas::{
    agent_tool_definitions, anthropic_tools_schema, anthropic_tools_schema_for,
    openai_tools_schema, openai_tools_schema_for, ToolDefinition,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileToolOutput {
    pub success: bool,
    pub stdout_tail: String,
    pub stderr: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_summary: Option<MemoryReport>,
}
