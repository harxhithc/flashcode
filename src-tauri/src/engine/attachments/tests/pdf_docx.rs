// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::{write_docx_zip, write_test_pdf, TempDirGuard};
use crate::engine::attachments::store::{AttachmentStore, MAX_DOCX_XML_BYTES, MAX_IMAGE_BYTES};
use crate::engine::error::AppError;
use std::fs;
use std::time::Instant;
use zip::CompressionMethod;

#[test]
fn extracts_docx_paragraphs_and_enforces_image_limit() {
    let dir = TempDirGuard::new("docx");
    let docx_path = dir.path().join("spec.docx");
    write_docx_zip(
        &docx_path,
        br#"<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>ADC1_CH0 is GPIO36</w:t></w:r></w:p></w:body></w:document>"#,
        CompressionMethod::Stored,
    );

    let store = AttachmentStore::new();
    let docx = store
        .process_attachment(docx_path.to_string_lossy().to_string())
        .expect("process docx");
    assert_eq!(docx.kind, "docx");
    assert!(docx
        .inline_text
        .unwrap_or_default()
        .contains("ADC1_CH0 is GPIO36"));

    let huge_png = dir.path().join("huge.png");
    fs::write(&huge_png, vec![0_u8; (MAX_IMAGE_BYTES as usize) + 128]).expect("write png");
    let err = store
        .process_attachment(huge_png.to_string_lossy().to_string())
        .expect_err("reject >5MB image");
    assert!(matches!(err, AppError::InvalidInput(_)));
}

#[test]
fn rejects_docx_zip_bomb_within_bounded_time() {
    let dir = TempDirGuard::new("bomb");
    let docx_path = dir.path().join("bomb.docx");
    let payload = format!(
        "<?xml version=\"1.0\"?><w:document><w:body><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:body></w:document>",
        "A".repeat(MAX_DOCX_XML_BYTES as usize + 4096)
    );
    write_docx_zip(&docx_path, payload.as_bytes(), CompressionMethod::Deflated);
    assert!(fs::metadata(&docx_path).expect("stat").len() < 1024 * 1024);

    let store = AttachmentStore::new();
    let started = Instant::now();
    let err = store
        .process_attachment(docx_path.to_string_lossy().to_string())
        .expect_err("zip bomb must be rejected");
    assert!(
        matches!(err, AppError::InvalidInput(ref m) if m.contains("decompression limit") || m.contains("zip bomb")),
        "unexpected error: {:?}",
        err
    );
    let budget_ms = if cfg!(debug_assertions) { 3000 } else { 250 };
    assert!(
        started.elapsed().as_millis() as u64 <= budget_ms,
        "zip-bomb rejection took {:?} (budget {}ms)",
        started.elapsed(),
        budget_ms
    );
}

#[test]
fn parses_real_pdf_and_keeps_pdf_retrieval_only() {
    let dir = TempDirGuard::new("pdf_real");
    let path = dir.path().join("peripheral.pdf");
    write_test_pdf(&path, &[Some(("GPIO21 SPI clock register 0x3A", 12))]);

    let store = AttachmentStore::new();
    let processed = store
        .process_attachment(path.to_string_lossy().to_string())
        .expect("process pdf");
    assert_eq!(processed.kind, "pdf");
    assert!(
        processed.inline_text.is_none(),
        "PDF must stay retrieval-only"
    );
    let hits = store.query_chunks(Some(processed.id), "GPIO21 register 0x3A".into(), 4);
    assert!(!hits.is_empty());
    assert_eq!(hits[0].page, Some(1));
}

#[test]
fn rejects_scanned_pdf_without_text_layer() {
    let dir = TempDirGuard::new("pdf_scan");
    let path = dir.path().join("scan.pdf");
    write_test_pdf(&path, &[None]);

    let store = AttachmentStore::new();
    let err = store
        .process_attachment(path.to_string_lossy().to_string())
        .expect_err("scanned pdf must be rejected");
    assert!(
        matches!(err, AppError::InvalidInput(ref m) if m.contains("no extractable text layer")),
        "unexpected error: {:?}",
        err
    );
}

#[test]
fn real_500_page_lopdf_extract_and_query_benchmark() {
    let dir = TempDirGuard::new("pdf_500");
    let path = dir.path().join("mcu_500p.pdf");
    let pages: Vec<Option<(&str, u32)>> = (1..=500usize)
        .map(|page_num| {
            let line = if page_num == 1 {
                "Table of Contents: Section 1 Overview ... 2, Section 9 SPI ... 347"
            } else if page_num == 347 {
                "SPI timing table: GPIO21 is SPI_CLK, f_max = 40 MHz, register 0x3A control."
            } else {
                "Reserved peripheral register offset 0x00 reset value 0x00000000."
            };
            Some((line, 10))
        })
        .collect();
    write_test_pdf(&path, &pages);

    let store = AttachmentStore::new();
    let started = Instant::now();
    let processed = store
        .process_attachment(path.to_string_lossy().to_string())
        .expect("process 500p pdf");
    let elapsed_ms = started.elapsed().as_millis();
    assert_eq!(processed.page_count, Some(500));
    assert!(processed.inline_text.is_none());
    let ingest_budget = if cfg!(debug_assertions) {
        10_000
    } else {
        3_000
    };
    assert!(
        elapsed_ms <= ingest_budget,
        "500-page lopdf ingest took {}ms (budget {}ms)",
        elapsed_ms,
        ingest_budget
    );

    let hits = store.query_chunks(
        Some(processed.id.clone()),
        "GPIO21 SPI_CLK f_max 0x3A".into(),
        4,
    );
    assert_eq!(
        hits.first().and_then(|c| c.page),
        Some(347),
        "expected buried page 347 to rank #1"
    );

    store.remove_document(&processed.id);
    assert_eq!(store.stored_doc_count(), 0);
}
