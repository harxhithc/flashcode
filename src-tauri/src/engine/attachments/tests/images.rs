// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::{write_synthetic_image, TempDirGuard};
use crate::engine::attachments::store::{
    AttachmentStore, MAX_IMAGE_EDGE_PX, MAX_RAW_IMAGE_BYTES, MAX_TEXT_BYTES,
};
use crate::engine::error::AppError;
use base64::Engine as _;
use std::fs;

#[test]
fn rejects_spoofed_corrupt_and_oversize_attachments() {
    let dir = TempDirGuard::new("spoof");
    let store = AttachmentStore::new();

    let spoofed_png = dir.path().join("spoofed.png");
    fs::write(&spoofed_png, b"this is definitely not a png").expect("write spoof");
    let err = store
        .process_attachment(spoofed_png.to_string_lossy().to_string())
        .expect_err("spoofed png must be rejected");
    assert!(
        matches!(err, AppError::InvalidInput(ref msg) if msg.contains("spoofed") || msg.contains("format")),
        "unexpected error: {:?}",
        err
    );

    let corrupt_pdf = dir.path().join("corrupt.pdf");
    fs::write(&corrupt_pdf, b"not a pdf at all").expect("write corrupt pdf");
    assert!(matches!(
        store
            .process_attachment(corrupt_pdf.to_string_lossy().to_string())
            .expect_err("corrupt pdf"),
        AppError::InvalidInput(_)
    ));

    let empty_pdf = dir.path().join("empty.pdf");
    fs::write(&empty_pdf, b"").expect("write empty pdf");
    assert!(matches!(
        store
            .process_attachment(empty_pdf.to_string_lossy().to_string())
            .expect_err("zero-byte pdf"),
        AppError::InvalidInput(_)
    ));

    let oversize_txt = dir.path().join("oversize.txt");
    let file = fs::File::create(&oversize_txt).expect("create oversize");
    file.set_len(MAX_TEXT_BYTES + 1024).expect("set len");
    let err = store
        .process_attachment(oversize_txt.to_string_lossy().to_string())
        .expect_err("oversize text");
    assert!(matches!(err, AppError::InvalidInput(ref m) if m.contains("20 MB")));

    let invalid_utf8 = dir.path().join("binary.txt");
    fs::write(&invalid_utf8, [0xFF, 0xFE, 0x00, 0x01]).expect("write binary");
    assert!(matches!(
        store
            .process_attachment(invalid_utf8.to_string_lossy().to_string())
            .expect_err("invalid utf8"),
        AppError::InvalidInput(_)
    ));
}

#[test]
fn oversized_schematic_png_is_downscaled_before_encoding() {
    let dir = TempDirGuard::new("downscale");
    let path = dir.path().join("schematic.png");
    write_synthetic_image(&path, 2000, 1800, image::ImageFormat::Png);

    let store = AttachmentStore::new();
    let processed = store
        .process_attachment(path.to_string_lossy().to_string())
        .expect("process png");
    assert_eq!(processed.kind, "image");
    let uri = processed.image_data_uri.expect("data uri");
    let encoded = uri.split_once(";base64,").expect("base64 prefix").1;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .expect("decode png");
    let decoded = image::load_from_memory(&bytes).expect("decode image");
    assert!(decoded.width().max(decoded.height()) <= MAX_IMAGE_EDGE_PX);
}

#[test]
fn jpeg_downscales_and_raw_10mb_limit_enforced() {
    let dir = TempDirGuard::new("jpeg_norm");
    let jpg_path = dir.path().join("schematic.jpg");
    write_synthetic_image(&jpg_path, 2000, 1800, image::ImageFormat::Jpeg);

    let store = AttachmentStore::new();
    let processed = store
        .process_attachment(jpg_path.to_string_lossy().to_string())
        .expect("process jpg");
    let uri = processed.image_data_uri.expect("data uri");
    let encoded = uri.split_once(";base64,").expect("base64").1;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .expect("decode jpg");
    let decoded = image::load_from_memory(&bytes).expect("load jpg");
    assert!(decoded.width().max(decoded.height()) <= MAX_IMAGE_EDGE_PX);
    assert_eq!(processed.size_bytes, bytes.len() as u64);

    let huge_jpg = dir.path().join("too_big.jpg");
    let f = fs::File::create(&huge_jpg).expect("create");
    f.set_len(MAX_RAW_IMAGE_BYTES + 1024).expect("set len");
    let err = store
        .process_attachment(huge_jpg.to_string_lossy().to_string())
        .expect_err("reject >10MB raw image");
    assert!(matches!(err, AppError::InvalidInput(ref m) if m.contains("10 MB")));
}
