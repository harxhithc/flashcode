use super::super::{ArduinoLibrary, CatalogEntry, LibrarySearchResult, MAX_PAGE_LIMIT};
use super::parsers::to_catalog_entry;
use crate::engine::dependencies::{normalize_token, strip_header_ext, DependencyEngine};
use crate::engine::library_scan::is_header_filename;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::Path;

fn parse_version_parts(raw: &str) -> (Vec<u64>, String) {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match trimmed.split_once(['-', '+']) {
        Some((c, p)) => (c, p),
        None => (trimmed, ""),
    };
    let nums = core
        .split('.')
        .map(|part| part.trim().parse::<u64>().unwrap_or(0))
        .collect();
    (nums, pre.to_ascii_lowercase())
}

pub(crate) fn compare_versions(a: &str, b: &str) -> Ordering {
    let (nums_a, pre_a) = parse_version_parts(a);
    let (nums_b, pre_b) = parse_version_parts(b);
    let max_len = nums_a.len().max(nums_b.len());
    for i in 0..max_len {
        let va = nums_a.get(i).copied().unwrap_or(0);
        let vb = nums_b.get(i).copied().unwrap_or(0);
        match va.cmp(&vb) {
            Ordering::Equal => continue,
            non_eq => return non_eq,
        }
    }
    match (pre_a.is_empty(), pre_b.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => pre_a.cmp(&pre_b),
    }
}

pub(crate) fn is_newer_version(latest: &str, current: &str) -> bool {
    let l = latest.trim();
    let c = current.trim();
    !l.is_empty() && !c.is_empty() && compare_versions(l, c) == Ordering::Greater
}

fn entry_matches(
    entry: &CatalogEntry,
    q_lower: &str,
    q_token: &str,
    resolved_lower: Option<&str>,
    cat_lower: &str,
) -> bool {
    if !cat_lower.is_empty() && cat_lower != "all" && entry.category_lower != cat_lower {
        return false;
    }
    if q_lower.is_empty() {
        return true;
    }
    if let Some(resolved) = resolved_lower {
        if entry.name_lower == resolved {
            return true;
        }
    }
    entry.name_lower.contains(q_lower)
        || entry.author_lower.contains(q_lower)
        || entry.sentence_lower.contains(q_lower)
        || entry.category_lower.contains(q_lower)
        || (!q_token.is_empty() && entry.token_lower.contains(q_token))
        || entry
            .provides_includes_lower
            .iter()
            .any(|inc| inc.contains(q_lower))
}

#[derive(Debug, Clone, Copy)]
pub struct LibraryQuery<'a> {
    pub query: &'a str,
    pub category: &'a str,
    pub installed_only: bool,
    pub offset: usize,
    pub limit: usize,
}

/// Resolves aliases and header queries directly against the already-loaded catalog
/// entries + curated header map without touching `REGISTRY_INDEX_CACHE` or disk.
fn resolve_alias_in_catalog(
    raw_query: &str,
    entries: &[CatalogEntry],
    by_name: &HashMap<String, usize>,
) -> Option<String> {
    let normalized = DependencyEngine::normalize_library_lookup_input(raw_query)?;
    let lower = normalized.to_ascii_lowercase();
    if by_name.contains_key(&lower) {
        return Some(lower);
    }
    if let Some(curated) = DependencyEngine::lookup_curated_library_name(&lower) {
        return Some(curated.to_ascii_lowercase());
    }
    let base = Path::new(&lower)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&lower);
    let stem_tok = normalize_token(strip_header_ext(base));
    if !stem_tok.is_empty() {
        if let Some(best) = entries
            .iter()
            .enumerate()
            .filter(|(_, e)| e.token_lower == stem_tok)
            .min_by_key(|(idx, e)| (e.popular_rank, e.item.name.len(), *idx))
            .map(|(_, e)| e.name_lower.clone())
        {
            return Some(best);
        }
    }
    let candidates: Vec<String> = if is_header_filename(&lower) {
        if base != lower {
            vec![lower.clone(), base.to_string()]
        } else {
            vec![lower]
        }
    } else {
        vec![format!("{}.h", lower), format!("{}.hpp", lower)]
    };
    entries
        .iter()
        .enumerate()
        .filter(|(_, e)| {
            e.provides_includes_lower.iter().any(|inc| {
                let inc_base = Path::new(inc)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(inc.as_str());
                candidates.iter().any(|c| inc == c || inc_base == c)
            })
        })
        .min_by_key(|(idx, e)| {
            let exact_tok = u8::from(e.token_lower != stem_tok);
            let prefix_penalty = u8::from(
                stem_tok.is_empty()
                    || (!e.token_lower.contains(&stem_tok) && !stem_tok.contains(&e.token_lower)),
            );
            (
                exact_tok,
                prefix_penalty,
                e.popular_rank,
                e.item.name.len(),
                *idx,
            )
        })
        .map(|(_, e)| e.name_lower.clone())
}

/// Filters, merges installation state, ranks, and slices paginated library results
/// without cloning non-matching entries.
pub fn query_indexed_paginated(
    entries: &[CatalogEntry],
    by_name: &HashMap<String, usize>,
    installed: &[ArduinoLibrary],
    q: LibraryQuery<'_>,
) -> LibrarySearchResult {
    let q_lower = q.query.trim().to_lowercase();
    let q_token = normalize_token(strip_header_ext(q.query.trim()));
    let resolved_lower = if !q_lower.is_empty() {
        resolve_alias_in_catalog(q.query.trim(), entries, by_name)
    } else {
        None
    };
    let cat_lower = q.category.trim().to_lowercase();
    let clamped_limit = q.limit.clamp(1, MAX_PAGE_LIMIT);
    let offset = q.offset;

    if q.installed_only {
        let installed_entries: Vec<CatalogEntry> =
            installed.iter().cloned().map(to_catalog_entry).collect();
        let mut ranked: Vec<(u8, usize)> = installed_entries
            .iter()
            .enumerate()
            .filter(|(_, e)| {
                entry_matches(e, &q_lower, &q_token, resolved_lower.as_deref(), &cat_lower)
            })
            .map(|(idx, e)| {
                let rank = if q_lower.is_empty()
                    || e.name_lower == q_lower
                    || resolved_lower.as_deref() == Some(e.name_lower.as_str())
                {
                    0
                } else if e.name_lower.starts_with(&q_lower) || e.token_lower == q_token {
                    1
                } else {
                    2
                };
                (rank, idx)
            })
            .collect();

        ranked.sort_by(|a, b| {
            a.0.cmp(&b.0).then_with(|| {
                installed_entries[a.1]
                    .name_lower
                    .cmp(&installed_entries[b.1].name_lower)
            })
        });

        let total = ranked.len();
        let libraries: Vec<ArduinoLibrary> = ranked
            .into_iter()
            .skip(offset)
            .take(clamped_limit)
            .map(|(_, idx)| {
                let mut item = installed_entries[idx].item.clone();
                if let Some(&cat_idx) = by_name.get(&installed_entries[idx].name_lower) {
                    let cat_item = &entries[cat_idx].item;
                    if item.author.is_empty() && !cat_item.author.is_empty() {
                        item.author = cat_item.author.clone();
                    }
                    if item.maintainer.is_none() && cat_item.maintainer.is_some() {
                        item.maintainer = cat_item.maintainer.clone();
                    }
                    if item.sentence.is_empty() && !cat_item.sentence.is_empty() {
                        item.sentence = cat_item.sentence.clone();
                    }
                    if item.paragraph.is_none() && cat_item.paragraph.is_some() {
                        item.paragraph = cat_item.paragraph.clone();
                    }
                    if item.website.is_none() && cat_item.website.is_some() {
                        item.website = cat_item.website.clone();
                    }
                    if (item.category.is_empty() || item.category == "Uncategorized")
                        && !cat_item.category.is_empty()
                    {
                        item.category = cat_item.category.clone();
                    }
                    if !cat_item.latest_version.is_empty() {
                        item.latest_version = cat_item.latest_version.clone();
                        item.has_update =
                            Some(item.installed_version.as_deref().is_some_and(|cur| {
                                is_newer_version(&cat_item.latest_version, cur)
                            }));
                    }
                    if !cat_item.available_versions.is_empty() {
                        item.available_versions = cat_item.available_versions.clone();
                    }
                }
                item
            })
            .collect();
        let has_more = offset + libraries.len() < total;
        return LibrarySearchResult {
            libraries,
            total,
            has_more,
            offset,
            catalog_available: !entries.is_empty(),
        };
    }

    let installed_map: HashMap<String, &ArduinoLibrary> = installed
        .iter()
        .map(|l| (l.name.to_lowercase(), l))
        .collect();

    let mut ranked: Vec<(u8, u8, u8, usize)> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| {
            entry_matches(e, &q_lower, &q_token, resolved_lower.as_deref(), &cat_lower)
        })
        .map(|(idx, e)| {
            let is_inst = installed_map.contains_key(&e.name_lower);
            let match_rank = if !q_lower.is_empty() {
                if e.name_lower == q_lower
                    || resolved_lower.as_deref() == Some(e.name_lower.as_str())
                {
                    0
                } else if e.name_lower.starts_with(&q_lower)
                    || (!q_token.is_empty() && e.token_lower == q_token)
                    || e.provides_includes_lower.iter().any(|inc| inc == &q_lower)
                {
                    1
                } else {
                    2
                }
            } else {
                u8::from(!is_inst)
            };
            let tier = if q_lower.is_empty() {
                e.popular_rank
            } else {
                0
            };
            (match_rank, tier, u8::from(!is_inst), idx)
        })
        .collect();

    ranked.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| entries[a.3].name_lower.cmp(&entries[b.3].name_lower))
    });

    let total = ranked.len();
    let libraries: Vec<ArduinoLibrary> = ranked
        .into_iter()
        .skip(offset)
        .take(clamped_limit)
        .map(|(_, _, _, idx)| {
            let entry = &entries[idx];
            let mut item = entry.item.clone();
            if let Some(inst) = installed_map.get(&entry.name_lower) {
                item.is_installed = true;
                item.installed_version = inst.installed_version.clone();
                item.install_dir = inst.install_dir.clone();
                item.has_update = Some(
                    inst.installed_version
                        .as_deref()
                        .is_some_and(|cur| is_newer_version(&item.latest_version, cur)),
                );
            }
            item
        })
        .collect();
    let has_more = offset + libraries.len() < total;

    LibrarySearchResult {
        libraries,
        total,
        has_more,
        offset,
        catalog_available: !entries.is_empty(),
    }
}

/// Backward-compatible full slice filter used by unit tests.
pub fn filter_and_merge_libraries(
    catalog: &[ArduinoLibrary],
    installed: &[ArduinoLibrary],
    query: &str,
    category: &str,
    installed_only: bool,
) -> LibrarySearchResult {
    let entries: Vec<CatalogEntry> = catalog.iter().cloned().map(to_catalog_entry).collect();
    let by_name: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();
    query_indexed_paginated(
        &entries,
        &by_name,
        installed,
        LibraryQuery {
            query,
            category,
            installed_only,
            offset: 0,
            limit: MAX_PAGE_LIMIT,
        },
    )
}
