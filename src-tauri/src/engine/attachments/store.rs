// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::ingest::process_agent_attachment_with_id;
use crate::engine::error::AppError;
use crate::extensions::{AttachmentChunk, ProcessedAttachment};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

impl AttachmentStore {
    pub fn new() -> Self {
        Self {
            store: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(1),
            access: AtomicU64::new(1),
        }
    }

    fn next_attachment_id(&self) -> String {
        let seq = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("att-{}", seq)
    }

    pub fn clear(&self) {
        let mut store = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        store.clear();
    }

    pub fn remove_document(&self, attachment_id: &str) {
        let mut store = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        store.remove(attachment_id);
    }

    #[cfg(test)]
    pub(super) fn stored_doc_count(&self) -> usize {
        self.store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }

    pub fn query_chunks(
        &self,
        attachment_id: Option<String>,
        query: String,
        top_k: usize,
    ) -> Vec<AttachmentChunk> {
        let top_k = top_k.clamp(1, 20);
        let mut store = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let seq = self.access.fetch_add(1, Ordering::Relaxed);

        match attachment_id.as_deref() {
            Some(id) if !id.trim().is_empty() => {
                let Some(doc) = store.get_mut(id) else {
                    return Vec::new();
                };
                doc.last_used = seq;
                let refs: Vec<&IndexedChunk> = doc.indexed.iter().collect();
                rank_indexed(&refs, &query, top_k)
            }
            _ => {
                for doc in store.values_mut() {
                    doc.last_used = seq;
                }
                let refs: Vec<&IndexedChunk> =
                    store.values().flat_map(|doc| doc.indexed.iter()).collect();
                rank_indexed(&refs, &query, top_k)
            }
        }
    }

    pub fn process_attachment(&self, file_path: String) -> Result<ProcessedAttachment, AppError> {
        let id = self.next_attachment_id();
        let (processed, chunks) = process_agent_attachment_with_id(&id, file_path)?;
        self.insert_document(id, chunks);
        Ok(processed)
    }

    /// Inserts pre-tokenized chunks and evicts the least-recently-used document
    /// whenever the 8-document / 40 MB session caps would be exceeded.
    fn insert_document(&self, id: String, chunks: Vec<AttachmentChunk>) {
        let indexed: Vec<IndexedChunk> = chunks.iter().map(index_chunk).collect();
        let bytes: usize = chunks
            .iter()
            .map(|c| c.text.len() + c.file_name.len() + c.id.len() + CHUNK_OVERHEAD_BYTES)
            .sum();

        let mut store = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut total: usize = store.values().map(|doc| doc.bytes).sum();
        while !store.is_empty()
            && (store.len() >= MAX_STORED_DOCS || total + bytes > MAX_STORE_BYTES)
        {
            let Some(oldest) = store
                .iter()
                .min_by_key(|(_, doc)| doc.last_used)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            if let Some(removed) = store.remove(&oldest) {
                total = total.saturating_sub(removed.bytes);
            }
        }
        store.insert(
            id,
            StoredDoc {
                indexed,
                bytes,
                last_used: self.access.fetch_add(1, Ordering::Relaxed),
            },
        );
    }
}

impl Default for AttachmentStore {
    fn default() -> Self {
        Self::new()
    }
}

pub(super) const MAX_RAW_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
pub(super) const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;
pub(super) const MAX_IMAGE_EDGE_PX: u32 = 1600;
pub(super) const MAX_TEXT_BYTES: u64 = 20 * 1024 * 1024;
pub(super) const MAX_DOCX_XML_BYTES: u64 = 32 * 1024 * 1024;
pub(super) const MAX_PDF_PAGES: usize = 1_500;
pub(super) const MAX_PDF_TEXT_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_CHUNKS_PER_DOC: usize = 2_500;
pub(super) const MAX_STORED_DOCS: usize = 8;
pub(super) const MAX_STORE_BYTES: usize = 40 * 1024 * 1024;
pub(super) const INLINE_TEXT_LIMIT: usize = 8 * 1024;
pub(super) const CHUNK_CHAR_SIZE: usize = 1500;
pub(super) const CHUNK_CHAR_OVERLAP: usize = 200;
pub(super) const CHUNK_OVERHEAD_BYTES: usize = 64;

#[derive(Clone)]
pub(super) struct IndexedChunk {
    pub(super) chunk: AttachmentChunk,
    pub(super) term_freq: HashMap<String, usize>,
    pub(super) token_count: usize,
}

pub(super) struct StoredDoc {
    pub(super) indexed: Vec<IndexedChunk>,
    pub(super) bytes: usize,
    pub(super) last_used: u64,
}

/// Per-instance attachment store owned by `AppState` (no global static state).
pub struct AttachmentStore {
    pub(super) store: Mutex<HashMap<String, StoredDoc>>,
    pub(super) counter: AtomicU64,
    pub(super) access: AtomicU64,
}

pub(super) fn chunk_text_segments(
    attachment_id: &str,
    file_name: &str,
    segments: &[(Option<usize>, String)],
) -> Vec<AttachmentChunk> {
    let mut chunks = Vec::new();
    let step = CHUNK_CHAR_SIZE.saturating_sub(CHUNK_CHAR_OVERLAP).max(1);

    for (page, text) in segments {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let char_offsets: Vec<usize> = trimmed.char_indices().map(|(i, _)| i).collect();
        let total_chars = char_offsets.len();
        if total_chars <= CHUNK_CHAR_SIZE {
            let chunk_index = chunks.len();
            chunks.push(AttachmentChunk {
                id: format!("{}-c{}", attachment_id, chunk_index),
                attachment_id: attachment_id.to_string(),
                file_name: file_name.to_string(),
                page: *page,
                chunk_index,
                text: trimmed.to_string(),
            });
            continue;
        }

        let mut start = 0usize;
        while start < total_chars {
            let end = (start + CHUNK_CHAR_SIZE).min(total_chars);
            let start_byte = char_offsets[start];
            let end_byte = if end == total_chars {
                trimmed.len()
            } else {
                char_offsets[end]
            };
            let slice = trimmed[start_byte..end_byte].trim();
            if !slice.is_empty() {
                let chunk_index = chunks.len();
                chunks.push(AttachmentChunk {
                    id: format!("{}-c{}", attachment_id, chunk_index),
                    attachment_id: attachment_id.to_string(),
                    file_name: file_name.to_string(),
                    page: *page,
                    chunk_index,
                    text: slice.to_string(),
                });
            }
            if end == total_chars {
                break;
            }
            start += step;
        }
    }

    chunks
}

/// Tokenizes hardware datasheet text. Hyphenated symbols (`SPI-MOSI`,
/// `0x1A-0x1F`, `GPIO-12`) emit both the compound token and its parts so a
/// query in either form still matches, while short pin names (`A0`, `D13`,
/// `SPI0`) survive the two-character minimum.
pub(super) fn tokenize(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in input.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-') {
        if raw.is_empty() {
            continue;
        }
        let lower = raw.to_ascii_lowercase();
        if lower.contains('-') {
            if lower.chars().count() >= 2 {
                out.push(lower.clone());
            }
            for part in lower.split('-') {
                if part.chars().count() >= 2 {
                    out.push(part.to_string());
                }
            }
        } else if lower.chars().count() >= 2 {
            out.push(lower);
        }
    }
    out
}

pub(super) fn index_chunk(chunk: &AttachmentChunk) -> IndexedChunk {
    let tokens = tokenize(&chunk.text);
    let mut term_freq: HashMap<String, usize> = HashMap::new();
    for token in &tokens {
        *term_freq.entry(token.clone()).or_insert(0) += 1;
    }
    IndexedChunk {
        chunk: chunk.clone(),
        term_freq,
        token_count: tokens.len(),
    }
}

/// BM25 over pre-tokenized chunks. A zero maximum score yields an empty result
/// instead of dumping the first `top_k` chunks (cover page / table of contents).
pub(super) fn rank_indexed(
    indexed: &[&IndexedChunk],
    query: &str,
    top_k: usize,
) -> Vec<AttachmentChunk> {
    if indexed.is_empty() || top_k == 0 {
        return Vec::new();
    }
    let query_terms: HashSet<String> = tokenize(query).into_iter().collect();
    if query_terms.is_empty() {
        return Vec::new();
    }

    let total_docs = indexed.len() as f64;
    let avg_dl =
        (indexed.iter().map(|doc| doc.token_count).sum::<usize>() as f64 / total_docs).max(1.0);

    let mut df: HashMap<&str, usize> = HashMap::new();
    for term in &query_terms {
        let count = indexed
            .iter()
            .filter(|doc| doc.term_freq.contains_key(term))
            .count();
        if count > 0 {
            df.insert(term.as_str(), count);
        }
    }

    let k1 = 1.5_f64;
    let b = 0.75_f64;
    let mut scored: Vec<(usize, f64)> = indexed
        .iter()
        .enumerate()
        .map(|(idx, doc)| {
            let dl = doc.token_count as f64;
            let mut score = 0.0;
            for term in &query_terms {
                let tf = *doc.term_freq.get(term).unwrap_or(&0) as f64;
                if tf > 0.0 {
                    let doc_freq = *df.get(term.as_str()).unwrap_or(&0) as f64;
                    let idf = ((total_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln();
                    let denom = tf + k1 * (1.0 - b + b * (dl / avg_dl));
                    score += idf * ((tf * (k1 + 1.0)) / denom);
                }
            }
            (idx, score)
        })
        .collect();

    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    if scored.first().is_none_or(|(_, score)| *score <= 0.0) {
        return Vec::new();
    }

    scored
        .into_iter()
        .filter(|(_, score)| *score > 0.0)
        .take(top_k)
        .map(|(idx, _)| indexed[idx].chunk.clone())
        .collect()
}

/// Scores and retrieves the top-k relevant chunks using BM25 keyword weighting.
pub fn rank_chunks_bm25(
    chunks: &[AttachmentChunk],
    query: &str,
    top_k: usize,
) -> Vec<AttachmentChunk> {
    let indexed: Vec<IndexedChunk> = chunks.iter().map(index_chunk).collect();
    let refs: Vec<&IndexedChunk> = indexed.iter().collect();
    rank_indexed(&refs, query, top_k)
}
