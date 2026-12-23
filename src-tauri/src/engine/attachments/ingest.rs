// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::store::{
    chunk_text_segments, INLINE_TEXT_LIMIT, MAX_CHUNKS_PER_DOC, MAX_DOCX_XML_BYTES,
    MAX_IMAGE_BYTES, MAX_IMAGE_EDGE_PX, MAX_PDF_PAGES, MAX_PDF_TEXT_BYTES, MAX_RAW_IMAGE_BYTES,
    MAX_TEXT_BYTES,
};
use crate::engine::error::AppError;
use crate::engine::paths::validate_safe_user_path;
use crate::extensions::{AttachmentChunk, ProcessedAttachment};
use base64::Engine as _;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

pub(super) fn process_agent_attachment_with_id(
    id: &str,
    file_path: String,
) -> Result<(ProcessedAttachment, Vec<AttachmentChunk>), AppError> {
    let id = id.to_string();
    let safe_path = validate_safe_user_path(&file_path, true)?;
    let meta = fs::metadata(&safe_path)?;
    if !meta.is_file() {
        return Err(AppError::InvalidInput(
            "Attachment path must point to a regular file".to_string(),
        ));
    }

    let file_name = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment")
        .to_string();
    let ext = safe_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let size_bytes = meta.len();

    if let Some(mime) = image_mime_for_ext(&ext) {
        if size_bytes > MAX_RAW_IMAGE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "Image '{}' exceeds the 10 MB raw limit ({:.1} MB)",
                file_name,
                size_bytes as f64 / (1024.0 * 1024.0)
            )));
        }
        validate_magic_bytes(&safe_path, &ext)?;
        let raw = normalize_image(fs::read(&safe_path)?, mime);
        let final_size = raw.len() as u64;
        if final_size > MAX_IMAGE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "Image '{}' exceeds the 5 MB normalized limit ({:.1} MB)",
                file_name,
                final_size as f64 / (1024.0 * 1024.0)
            )));
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(&raw);
        let data_uri = format!("data:{};base64,{}", mime, encoded);
        return Ok((
            ProcessedAttachment {
                id,
                file_name: file_name.clone(),
                file_path: safe_path.to_string_lossy().to_string(),
                kind: "image".to_string(),
                size_bytes: final_size,
                page_count: None,
                chunk_count: 0,
                summary: format!("Image ({}, {} KB)", mime, (final_size / 1024).max(1)),
                inline_text: None,
                image_data_uri: Some(data_uri),
                mime_type: Some(mime.to_string()),
            },
            Vec::new(),
        ));
    }

    if size_bytes > MAX_TEXT_BYTES {
        return Err(AppError::InvalidInput(format!(
            "Document '{}' exceeds the 20 MB limit",
            file_name
        )));
    }

    let (kind, segments, page_count) = match ext.as_str() {
        "pdf" => {
            validate_magic_bytes(&safe_path, &ext)?;
            let pages = extract_pdf_pages(&safe_path)?;
            let count = pages.len();
            ("pdf".to_string(), pages, Some(count))
        }
        "docx" => {
            validate_magic_bytes(&safe_path, &ext)?;
            let text = extract_docx_text(&safe_path)?;
            ("docx".to_string(), vec![(None, text)], None)
        }
        "md" | "txt" | "csv" | "log" | "ino" | "cpp" | "c" | "h" | "hpp" | "json" | "yaml"
        | "yml" => {
            let text = fs::read_to_string(&safe_path).map_err(|e| {
                AppError::InvalidInput(format!("Failed to read UTF-8 text file: {}", e))
            })?;
            ("text".to_string(), vec![(None, text)], None)
        }
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported attachment format '.{}'. Supported: PDF, DOCX, MD, CSV, TXT, PNG, JPG, WEBP.",
                other
            )));
        }
    };

    let chunks = chunk_text_segments(&id, &file_name, &segments);
    if chunks.len() > MAX_CHUNKS_PER_DOC {
        return Err(AppError::InvalidInput(format!(
            "Document '{}' produced {} chunks, exceeding the {} chunk limit.",
            file_name,
            chunks.len(),
            MAX_CHUNKS_PER_DOC
        )));
    }
    let chunk_count = chunks.len();

    // PDFs are retrieval-only: never build a redundant full-document string.
    let inline_text = if kind == "pdf" {
        None
    } else {
        let full_text: String = segments
            .iter()
            .map(|(_, text)| text.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        if full_text.len() <= INLINE_TEXT_LIMIT {
            Some(full_text)
        } else {
            None
        }
    };

    let summary = match page_count {
        Some(pages) => format!("PDF ({} pages, {} chunks indexed)", pages, chunk_count),
        None => format!("{} ({} chunks indexed)", kind.to_uppercase(), chunk_count),
    };

    Ok((
        ProcessedAttachment {
            id,
            file_name,
            file_path: safe_path.to_string_lossy().to_string(),
            kind,
            size_bytes,
            page_count,
            chunk_count,
            summary,
            inline_text,
            image_data_uri: None,
            mime_type: None,
        },
        chunks,
    ))
}

fn read_header(path: &Path, len: usize) -> Result<Vec<u8>, AppError> {
    let mut file = fs::File::open(path)?;
    let mut buf = vec![0_u8; len];
    let mut read = 0;
    while read < len {
        match file.read(&mut buf[read..])? {
            0 => break,
            n => read += n,
        }
    }
    buf.truncate(read);
    Ok(buf)
}

/// Reads UTF-8 text from `reader`, aborting once output exceeds `max_bytes`.
pub(super) fn read_bounded_utf8(
    reader: impl Read,
    max_bytes: u64,
    read_err_prefix: &str,
    limit_err: String,
) -> Result<String, AppError> {
    let mut limited = reader.take(max_bytes + 1);
    let mut out = String::new();
    limited
        .read_to_string(&mut out)
        .map_err(|e| AppError::InvalidInput(format!("{}: {}", read_err_prefix, e)))?;
    if out.len() as u64 > max_bytes {
        return Err(AppError::InvalidInput(limit_err));
    }
    Ok(out)
}

/// Validates file signatures so spoofed extensions never reach a parser or a
/// vision provider. Text formats are validated by strict UTF-8 decoding later.
pub(super) fn validate_magic_bytes(path: &Path, ext: &str) -> Result<(), AppError> {
    let header = read_header(path, 12)?;
    let matches = match ext {
        "png" => header.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" | "jpeg" => header.starts_with(&[0xFF, 0xD8, 0xFF]),
        "webp" => header.len() >= 12 && &header[0..4] == b"RIFF" && &header[8..12] == b"WEBP",
        "pdf" => header.starts_with(b"%PDF-"),
        "docx" => header.starts_with(b"PK\x03\x04"),
        _ => return Ok(()),
    };
    if matches {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!(
            "File content does not match the '.{}' format (spoofed or corrupt attachment).",
            ext
        )))
    }
}

pub(super) fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Downscales oversized schematic images (PNG, JPEG, WEBP) to a readable
/// `1600 px` longest edge so base64 expansion stays inside the per-turn payload budget.
pub(super) fn normalize_image(raw: Vec<u8>, mime: &str) -> Vec<u8> {
    let fmt = match mime {
        "image/png" => image::ImageFormat::Png,
        "image/jpeg" => image::ImageFormat::Jpeg,
        "image/webp" => image::ImageFormat::WebP,
        _ => return raw,
    };
    let Ok(img) = image::load_from_memory_with_format(&raw, fmt) else {
        return raw;
    };
    if img.width().max(img.height()) <= MAX_IMAGE_EDGE_PX && (raw.len() as u64) <= MAX_IMAGE_BYTES {
        return raw;
    }
    let resized = if img.width().max(img.height()) > MAX_IMAGE_EDGE_PX {
        img.resize(
            MAX_IMAGE_EDGE_PX,
            MAX_IMAGE_EDGE_PX,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        img
    };
    let mut out = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut out);
    if resized.write_to(&mut cursor, fmt).is_err() {
        return raw;
    }
    if out.len() < raw.len() {
        out
    } else {
        raw
    }
}

pub(super) fn extract_pdf_pages(path: &Path) -> Result<Vec<(Option<usize>, String)>, AppError> {
    let doc = lopdf::Document::load(path)
        .map_err(|e| AppError::InvalidInput(format!("Failed to parse PDF: {}", e)))?;
    let pages = doc.get_pages();
    if pages.len() > MAX_PDF_PAGES {
        return Err(AppError::InvalidInput(format!(
            "PDF has {} pages, exceeding the {} page limit.",
            pages.len(),
            MAX_PDF_PAGES
        )));
    }
    let mut page_nums: Vec<u32> = pages.keys().copied().collect();
    page_nums.sort_unstable();

    let mut extracted = Vec::with_capacity(page_nums.len());
    let mut extracted_bytes = 0usize;
    for page_num in page_nums {
        if let Ok(text) = doc.extract_text(&[page_num]) {
            let normalized = text.trim().to_string();
            if !normalized.is_empty() {
                extracted_bytes += normalized.len();
                if extracted_bytes > MAX_PDF_TEXT_BYTES {
                    return Err(AppError::InvalidInput(format!(
                        "PDF text layer exceeds the {} MB extraction limit.",
                        MAX_PDF_TEXT_BYTES / (1024 * 1024)
                    )));
                }
                extracted.push((
                    Some(page_num as usize),
                    format!("[Page {}]\n{}", page_num, normalized),
                ));
            }
        }
    }

    if extracted.is_empty() {
        return Err(AppError::InvalidInput(
            "PDF contains no extractable text layer (scanned image PDFs can be attached as PNG/JPG)."
                .to_string(),
        ));
    }
    Ok(extracted)
}

pub(super) fn extract_docx_text(path: &Path) -> Result<String, AppError> {
    let file = fs::File::open(path)?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| AppError::InvalidInput(format!("Invalid DOCX archive: {}", e)))?;
    let doc_xml = archive
        .by_name("word/document.xml")
        .map_err(|_| AppError::InvalidInput("DOCX is missing word/document.xml".to_string()))?;

    // Hard cap on decompressed XML: a zip-bomb stops here instead of OOMing.
    let xml_str = read_bounded_utf8(
        doc_xml,
        MAX_DOCX_XML_BYTES,
        "Failed to read DOCX XML",
        format!(
            "DOCX word/document.xml exceeds the {} MB decompression limit (possible zip bomb).",
            MAX_DOCX_XML_BYTES / (1024 * 1024)
        ),
    )?;

    let mut reader = Reader::from_str(&xml_str);
    reader.config_mut().trim_text(false);
    let mut out = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Text(ev)) => {
                let raw = ev.xml10_content();
                match quick_xml::escape::unescape(raw.as_ref()) {
                    Ok(decoded) => out.push_str(decoded.as_ref()),
                    Err(_) => out.push_str(raw.as_ref()),
                }
            }
            Ok(Event::Empty(ev)) => match ev.name().as_ref() {
                "w:tab" => out.push('\t'),
                "w:br" => out.push('\n'),
                _ => {}
            },
            Ok(Event::End(ev)) => match ev.name().as_ref() {
                "w:p" | "w:tr" => {
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
                "w:tc" => out.push('\t'),
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(AppError::InvalidInput(format!("Malformed DOCX XML: {}", e)));
            }
            _ => {}
        }
    }

    Ok(out.trim().to_string())
}
