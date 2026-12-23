// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::TempDirGuard;
use crate::engine::attachments::store::{
    chunk_text_segments, index_chunk, rank_indexed, AttachmentStore, IndexedChunk,
    MAX_CHUNKS_PER_DOC, MAX_STORED_DOCS,
};
use crate::engine::error::AppError;
use std::fs;
use std::time::Instant;

#[test]
fn store_evicts_least_recently_used_documents_past_cap() {
    let dir = TempDirGuard::new("evict");
    let store = AttachmentStore::new();
    for i in 0..(MAX_STORED_DOCS + 2) {
        let path = dir.path().join(format!("notes_{}.md", i));
        fs::write(&path, format!("GPIO{} is pin {}.", i, i)).expect("write md");
        store
            .process_attachment(path.to_string_lossy().to_string())
            .expect("process");
    }
    assert_eq!(store.stored_doc_count(), MAX_STORED_DOCS);
}

#[test]
fn rejects_documents_exceeding_chunk_cap() {
    let dir = TempDirGuard::new("chunks");
    let path = dir.path().join("huge.md");
    fs::write(
        &path,
        "GPIO21 SPI register 0x3A timing table row.\n".repeat(120_000),
    )
    .expect("write");
    let store = AttachmentStore::new();
    let err = store
        .process_attachment(path.to_string_lossy().to_string())
        .expect_err("chunk cap");
    assert!(
        matches!(err, AppError::InvalidInput(ref m) if m.contains("chunk limit")),
        "unexpected error: {:?}",
        err
    );
}

#[test]
fn large_datasheet_chunking_and_retrieval_benchmark() {
    let mut segments: Vec<(Option<usize>, String)> = Vec::new();
    segments.push((
        Some(1),
        format!(
            "[Page 1]\nTable of Contents\nSPI .... 347\nGPIO21 .... 347\nregister 0x3A .... 412\n{}",
            "revision history row ".repeat(120)
        ),
    ));
    for page in 2..=500usize {
        segments.push((
            Some(page),
            format!(
                "[Page {}]\nperipheral register table\n{}",
                page,
                "offset 0x00 reset 0x0 reserved field description row\n".repeat(40)
            ),
        ));
    }
    segments.push((
        Some(347),
        "[Page 347]\nSPI timing: GPIO21 is SPI clock, f_max = 40 MHz, register 0x3A control."
            .to_string(),
    ));
    segments.push((
        Some(412),
        "[Page 412]\nregister 0x3A bit definitions for SPI clock divider and GPIO21 mux."
            .to_string(),
    ));

    let started = Instant::now();
    let chunks = chunk_text_segments("att-bench", "esp32_peripheral.pdf", &segments);
    assert!(
        chunks.len() <= MAX_CHUNKS_PER_DOC,
        "chunks: {}",
        chunks.len()
    );
    assert!(
        started.elapsed().as_millis() <= 3000,
        "chunk+index took {:?}",
        started.elapsed()
    );

    // Index once (ingest-time work) and measure the query path only, matching
    // AttachmentStore::query_chunks which never re-tokenizes on lookup.
    let indexed: Vec<IndexedChunk> = chunks.iter().map(index_chunk).collect();
    let refs: Vec<&IndexedChunk> = indexed.iter().collect();

    let hits = rank_indexed(&refs, "GPIO21 SPI clock max frequency 0x3A", 4);
    assert_eq!(
        hits.first().and_then(|c| c.page),
        Some(347),
        "buried target page must rank #1, got {:?}",
        hits.iter().map(|c| c.page).collect::<Vec<_>>()
    );

    let mut timings: Vec<std::time::Duration> = Vec::new();
    for _ in 0..50 {
        let t = Instant::now();
        let _ = rank_indexed(&refs, "GPIO21 SPI clock", 4);
        timings.push(t.elapsed());
    }
    timings.sort();
    let p95 = timings[(timings.len() * 95 / 100).min(timings.len() - 1)];
    // Debug builds run unoptimized and the harness runs tests in parallel with
    // heavy zip-bomb work, so only the release budget mirrors the certification
    // threshold (p95 <= 15 ms).
    let budget_ms = if cfg!(debug_assertions) { 250 } else { 15 };
    assert!(
        p95.as_millis() as u64 <= budget_ms,
        "query p95 {:?} exceeds {}ms budget",
        p95,
        budget_ms
    );
}
