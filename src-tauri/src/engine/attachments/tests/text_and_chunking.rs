// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::{make_chunk, TempDirGuard};
use crate::engine::attachments::store::{
    chunk_text_segments, rank_chunks_bm25, tokenize, AttachmentStore, CHUNK_CHAR_SIZE,
};
use std::fs;

#[test]
fn chunks_preserve_page_markers_and_utf8_boundaries() {
    let content = "GPIO21 PWM pin ".repeat(250);
    let chunks = chunk_text_segments("att-test", "esp32_datasheet.pdf", &[(Some(4), content)]);
    assert!(chunks.len() >= 2);
    assert_eq!(chunks[0].page, Some(4));
    assert!(chunks[0].text.len() <= CHUNK_CHAR_SIZE * 4);
}

#[test]
fn bm25_ranks_pinout_chunk_highest() {
    let chunks = vec![
        make_chunk(
            "1",
            Some(1),
            0,
            "Table of contents and revision history for MCU series.",
        ),
        make_chunk(
            "2",
            Some(12),
            1,
            "I2C SDA uses GPIO21 and SCL uses GPIO22 with 4.7k pullups.",
        ),
    ];
    let hits = rank_chunks_bm25(&chunks, "Which GPIO pins are SDA and SCL for I2C?", 1);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].page, Some(12));
}

#[test]
fn processes_markdown_and_queries_chunks() {
    let dir = TempDirGuard::new("md");
    let md_path = dir.path().join("notes.md");
    fs::write(
        &md_path,
        "# Pin Map\nSPI MOSI is pin 23.\nUART0 TX is GPIO1.\n",
    )
    .expect("write md");

    let store = AttachmentStore::new();
    let processed = store
        .process_attachment(md_path.to_string_lossy().to_string())
        .expect("process md");
    assert_eq!(processed.kind, "text");
    assert!(processed.inline_text.is_some());

    let hits = store.query_chunks(Some(processed.id), "MOSI pin".into(), 2);
    assert_eq!(hits.len(), 1);
    assert!(hits[0].text.contains("MOSI is pin 23"));
}

#[test]
fn tokenizer_keeps_hyphenated_symbols_and_short_pin_tokens() {
    let tokens = tokenize("SPI-MOSI on GPIO-12, A0 and D13, register 0x1A-0x1F");
    for expected in [
        "spi-mosi",
        "spi",
        "mosi",
        "gpio-12",
        "gpio",
        "12",
        "a0",
        "d13",
        "0x1a-0x1f",
        "0x1a",
        "0x1f",
    ] {
        assert!(
            tokens.iter().any(|t| t == expected),
            "expected token '{}' in {:?}",
            expected,
            tokens
        );
    }
}

#[test]
fn zero_hit_query_returns_empty_instead_of_toc_chunks() {
    let chunks = vec![
        make_chunk(
            "toc",
            Some(1),
            0,
            "Table of Contents\n1. Overview ........ 3\n2. SPI registers ... 40",
        ),
        make_chunk(
            "reg",
            Some(347),
            1,
            "SPI clock register 0x3A supports f_max = 40 MHz on GPIO21.",
        ),
    ];
    let hits = rank_chunks_bm25(&chunks, "ZZZ_NONEXISTENT_REGISTER_999", 4);
    assert!(
        hits.is_empty(),
        "zero-hit query must not dump TOC: {:?}",
        hits
    );
}
