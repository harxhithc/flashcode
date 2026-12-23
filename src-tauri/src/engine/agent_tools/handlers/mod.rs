// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

mod library_api;
mod library_examples;
mod library_index;
mod library_resolve;
mod migration;
mod misc_handlers;
mod patch;
mod paths;
mod read_handlers;
mod search;

use super::CompileToolOutput;
use serde::Deserialize;
use std::path::PathBuf;
use std::time::Duration;

pub(super) const MAX_READ_FILE_BYTES: u64 = 512 * 1024;
pub(super) const MAX_WRITE_FILE_BYTES: u64 = 512 * 1024;
pub(super) const LIBRARY_INDEX_TTL: Duration = Duration::from_secs(30);
pub(super) const MAX_READ_LINES_PER_CALL: usize = 120;
pub(super) const MAX_READ_CHARS_PER_CALL: usize = 4_500;
pub(super) const MAX_SEARCH_MATCHES: usize = 25;
pub(super) const MAX_SYMBOL_MATCHES: usize = 40;
pub(super) const MAX_FIND_FILES: usize = 50;
pub(super) const MAX_SUGGESTIONS: usize = 5;
pub(super) const MAX_SNIPPET_CHARS: usize = 180;
pub(super) const MAX_SYMBOL_SNIPPET_CHARS: usize = 240;
pub(super) const MAX_WORKSPACE_DEPTH: usize = 4;
pub(super) const MAX_LIBRARY_DEPTH: usize = 8;
pub(super) const MAX_SEARCH_FILES: usize = 20_000;
pub(super) const MAX_LIBRARY_HEADERS: usize = 120;
pub(super) const MAX_LIBRARY_EXAMPLES: usize = 30;
pub(super) const MAX_STDERR_CHARS: usize = 8000;
pub(super) const MAX_STDOUT_TAIL_LINES: usize = 40;

#[derive(Debug, Clone)]
pub(super) struct LibraryRecord {
    pub(super) name: String,
    pub(super) version: String,
    pub(super) path: PathBuf,
    pub(super) source: String,
}

#[derive(Debug, Clone)]
pub(super) struct SearchFile {
    pub(super) abs_path: PathBuf,
    pub(super) rel_path: String,
    pub(super) library: Option<String>,
    pub(super) library_version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ReadFileArgs {
    #[serde(alias = "file", alias = "file_path", alias = "filename")]
    pub(super) path: String,
    pub(super) start_line: Option<usize>,
    pub(super) end_line: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SearchWorkspaceArgs {
    pub(super) query: String,
    #[serde(default, alias = "file", alias = "file_path", alias = "filename")]
    pub(super) path: Option<String>,
    #[serde(default)]
    pub(super) scope: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct FindFilesArgs {
    pub(super) pattern: String,
    #[serde(default)]
    pub(super) scope: Option<String>,
    pub(super) limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct FindSymbolArgs {
    pub(super) symbol: String,
    #[serde(default)]
    pub(super) scope: Option<String>,
    #[serde(default)]
    pub(super) kind: Option<String>,
    pub(super) limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ListLibrariesArgs {
    #[serde(default)]
    pub(super) query: Option<String>,
    pub(super) limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LibraryInfoArgs {
    pub(super) name: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct ReadLibraryHeaderArgs {
    pub(super) library: String,
    #[serde(default)]
    pub(super) path: Option<String>,
    pub(super) start_line: Option<usize>,
    pub(super) end_line: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LibraryApiArgs {
    #[serde(alias = "name")]
    pub(super) library: String,
    #[serde(default, alias = "class")]
    pub(super) class_name: Option<String>,
    #[serde(default, alias = "query")]
    pub(super) symbol: Option<String>,
    #[serde(default)]
    pub(super) include_dependent_types: Option<bool>,
    #[serde(default)]
    pub(super) include_migration: Option<bool>,
    #[serde(default)]
    pub(super) from_version: Option<String>,
    #[serde(default)]
    pub(super) limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LibraryExamplesArgs {
    #[serde(alias = "name")]
    pub(super) library: String,
    #[serde(default, alias = "symbol")]
    pub(super) query: Option<String>,
    #[serde(default)]
    pub(super) limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LibraryMigrationArgs {
    #[serde(alias = "name")]
    pub(super) library: String,
    #[serde(default, alias = "removed_symbol")]
    pub(super) symbol: Option<String>,
    #[serde(default, alias = "class")]
    pub(super) class_name: Option<String>,
    #[serde(default)]
    pub(super) from_version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct PatchEdit {
    pub(super) old_text: String,
    pub(super) new_text: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct ApplyPatchArgs {
    #[serde(alias = "file", alias = "file_path", alias = "filename")]
    pub(super) path: String,
    #[serde(default)]
    pub(super) patch: Option<String>,
    #[serde(default)]
    pub(super) edits: Option<Vec<PatchEdit>>,
    pub(super) summary: String,
    #[serde(default)]
    pub(super) auto_apply: Option<bool>,
    #[serde(default)]
    pub(super) dry_run: Option<bool>,
    #[serde(default)]
    pub(super) verify: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ProposeFileEditArgs {
    #[serde(alias = "file", alias = "file_path", alias = "filename")]
    pub(super) path: String,
    #[serde(alias = "content", alias = "code")]
    pub(super) new_content: String,
    pub(super) summary: String,
    #[serde(default)]
    pub(super) auto_apply: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SearchInstallLibraryArgs {
    pub(super) library_name: String,
    #[serde(default)]
    pub(super) confirmed: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SetTargetBoardArgs {
    #[serde(alias = "board", alias = "target")]
    pub(super) fqbn: String,
    #[serde(default)]
    pub(super) reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ReadSerialSnapshotArgs {
    pub(super) lines: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(super) struct QueryAttachmentChunksArgs {
    pub(super) query: String,
    pub(super) attachment_id: Option<String>,
    pub(super) top_k: Option<usize>,
}

pub(super) const MAX_ATTACHMENT_TOOL_CHUNKS: usize = 4;

pub(super) use library_api::handle_library_api;
#[cfg(test)]
pub(crate) use library_api::library_api_with_roots;
pub(super) use library_examples::handle_library_examples;
#[cfg(test)]
pub(crate) use library_examples::library_examples_with_roots;
#[cfg(test)]
pub(super) use library_resolve::read_file_with_roots;
pub(super) use migration::handle_library_migration;
#[cfg(test)]
pub(crate) use migration::library_migration_with_roots;
#[cfg(test)]
pub(crate) use misc_handlers::resolve_target_board_from_list;
pub(super) use misc_handlers::{
    handle_compile_active_sketch_with_cancel, handle_get_compile_diagnostics,
    handle_propose_file_edit, handle_query_attachment_chunks, handle_read_serial_snapshot,
    handle_search_and_install_library, handle_set_target_board,
};
pub(super) use patch::handle_apply_patch_with_cancel;
pub(super) use read_handlers::{
    handle_find_files, handle_find_symbol, handle_library_info, handle_list_libraries,
    handle_list_workspace_files, handle_read_file, handle_read_library_header,
    handle_search_workspace,
};
