use crate::engine::diagnostics::{
    CompilerDiagnostic, DiagnosticContextLine, DiagnosticReport, UsedLibraryInfo,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const DEFAULT_CONTEXT_PACK_TOKEN_BUDGET: usize = 1_800;
pub(super) const MIN_CONTEXT_PACK_TOKEN_BUDGET: usize = 120;
pub(super) const MAX_CONTEXT_PACK_TOKEN_BUDGET: usize = 8_000;

pub(super) const MAX_CONTEXT_DIAGNOSTICS: usize = 6;
pub(super) const MAX_RESOLVED_SYMBOLS: usize = 6;
pub(super) const MAX_DEPENDENT_TYPES: usize = 4;
pub(super) const MAX_REPLACEMENT_HINTS: usize = 4;
pub(super) const MAX_SUGGESTIONS_PER_HINT: usize = 3;
pub(super) const MAX_EXAMPLE_SNIPPETS: usize = 2;
pub(super) const MAX_EXAMPLE_SCAN_FILES: usize = 300;
pub(super) const MAX_TYPE_DEF_LINES: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedInclude {
    pub header: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_library: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedSymbol {
    pub symbol: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub library: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub header: String,
    pub abs_path: String,
    pub line: usize,
    pub declaration: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docs_excerpt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FailingSourceRange {
    pub file: String,
    pub start_line: usize,
    pub end_line: usize,
    pub lines: Vec<DiagnosticContextLine>,
}

pub(super) const MAX_LOCAL_INCLUDE_FILES: usize = 64;
pub(super) const MAX_MACROS_PER_DEPENDENT_TYPE: usize = 8;
pub(super) const MAX_MACRO_VALUE_CHARS: usize = 120;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MacroDefinitionHint {
    pub name: String,
    pub value: String,
    pub header: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DependentTypeField {
    pub name: String,
    pub field_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DependentTypeDef {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub library: Option<String>,
    pub header: String,
    pub line: usize,
    pub definition: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<DependentTypeField>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub macro_definitions: Vec<MacroDefinitionHint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolReplacementCandidate {
    pub symbol: String,
    pub header: String,
    pub line: usize,
    pub declaration: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docs_excerpt: Option<String>,
    pub score: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolReplacementHint {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    pub removed_symbol: String,
    pub suggestions: Vec<SymbolReplacementCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExampleSnippet {
    pub library: String,
    pub file: String,
    pub start_line: usize,
    pub end_line: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub matched_symbols: Vec<String>,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContextPack {
    pub token_budget: usize,
    pub estimated_tokens: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub included_sections: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub omitted_sections: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<CompilerDiagnostic>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_ranges: Vec<FailingSourceRange>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub api_signatures: Vec<ResolvedSymbol>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependent_types: Vec<DependentTypeDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replacement_hints: Vec<SymbolReplacementHint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub example_snippets: Vec<ExampleSnippet>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub libraries: Vec<UsedLibraryInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub includes: Vec<ResolvedInclude>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepairContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_fqbn: Option<String>,
    pub report: DiagnosticReport,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub includes: Vec<ResolvedInclude>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub symbols: Vec<ResolvedSymbol>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub libraries: Vec<UsedLibraryInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_pack: Option<ContextPack>,
    pub prompt_context: String,
}

#[derive(Debug, Clone)]
pub(super) struct InstalledLib {
    pub(super) name: String,
    pub(super) version: String,
    pub(super) path: PathBuf,
    pub(super) is_core: bool,
    pub(super) architectures: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct CachedHeader {
    pub(crate) lib_name: String,
    pub(crate) lib_version: String,
    pub(crate) lib_dir: String,
    pub(crate) rel_path: String,
    pub(crate) abs_path: PathBuf,
    pub(crate) content: String,
}

#[derive(Debug, Clone)]
pub(super) struct MissingMemberQuery {
    pub(super) class_name: Option<String>,
    pub(super) member_name: String,
    pub(super) compiler_suggestion: Option<String>,
}
