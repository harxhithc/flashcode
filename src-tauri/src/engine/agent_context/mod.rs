mod context_pack;
mod cpp_params;
mod cpp_symbols;
mod diagnostics_query;
mod examples;
mod headers;
mod includes;
mod render;
mod repair_api;
mod repair_pipeline;
mod similarity;
mod type_defs;
mod types;

#[cfg(test)]
mod tests;

pub use repair_api::{
    build_repair_context_with_cached_report, build_repair_context_with_roots_and_budget,
};
pub use types::{
    ContextPack, DependentTypeDef, DependentTypeField, ExampleSnippet, FailingSourceRange,
    MacroDefinitionHint, RepairContext, ResolvedInclude, ResolvedSymbol,
    SymbolReplacementCandidate, SymbolReplacementHint, DEFAULT_CONTEXT_PACK_TOKEN_BUDGET,
};

#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use cpp_symbols::{
    build_class_bases_map, class_hierarchy_chain, parse_class_decl_header,
};
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use diagnostics_query::{
    clean_cpp_class_name, contains_ident, extract_declaration_and_docs,
};
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use examples::collect_example_files;
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use similarity::{
    collect_class_members, extract_member_name_from_line, score_member_similarity, ClassMemberDecl,
};
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use type_defs::resolve_dependent_types_for_decls;
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use type_defs::{find_type_definition_in_header, populate_dependent_type_macros};
#[cfg_attr(not(feature = "proprietary"), allow(unused_imports))]
pub(crate) use types::CachedHeader;
