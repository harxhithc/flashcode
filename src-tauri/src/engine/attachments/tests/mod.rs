// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use crate::extensions::AttachmentChunk;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use zip::CompressionMethod;

mod benchmarks;
mod images;
mod pdf_docx;
mod text_and_chunking;

pub(super) struct TempDirGuard(PathBuf);

impl TempDirGuard {
    pub(super) fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("flashcode_att_{}_{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).expect("create test temp dir");
        Self(p)
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn make_chunk(
    id: &str,
    page: Option<usize>,
    chunk_index: usize,
    text: &str,
) -> AttachmentChunk {
    AttachmentChunk {
        id: id.into(),
        attachment_id: "att".into(),
        file_name: "ds.pdf".into(),
        page,
        chunk_index,
        text: text.into(),
    }
}

pub(super) fn write_docx_zip(path: &Path, xml: &[u8], method: CompressionMethod) {
    let file = fs::File::create(path).expect("create docx");
    let mut zip = zip::ZipWriter::new(file);
    zip.start_file::<_, ()>(
        "word/document.xml",
        zip::write::FileOptions::default().compression_method(method),
    )
    .expect("start xml");
    zip.write_all(xml).expect("write xml");
    zip.finish().expect("finish zip");
}

pub(super) fn write_test_pdf(path: &Path, pages: &[Option<(&str, u32)>]) {
    use lopdf::{dictionary, Document, Object, Stream};

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let resources_id = if pages.iter().any(|p| p.is_some()) {
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        Some(doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => Object::Reference(font_id) },
        }))
    } else {
        None
    };

    let mut kids = Vec::with_capacity(pages.len());
    for page in pages {
        let (stream_bytes, include_resources) = match page {
            Some((line, font_size)) => (
                format!("BT /F1 {} Tf 72 720 Td ({}) Tj ET", font_size, line).into_bytes(),
                true,
            ),
            None => (Vec::new(), false),
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, stream_bytes));
        let mut page_dict = dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "Contents" => Object::Reference(content_id),
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        };
        if include_resources {
            if let Some(res_id) = resources_id {
                page_dict.set("Resources", Object::Reference(res_id));
            }
        }
        let page_id = doc.add_object(page_dict);
        kids.push(Object::Reference(page_id));
    }

    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => pages.len() as i64,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => Object::Reference(pages_id),
    });
    doc.trailer.set("Root", Object::Reference(catalog_id));
    doc.save(path).expect("save test pdf");
}

pub(super) fn write_synthetic_image(path: &Path, width: u32, height: u32, fmt: image::ImageFormat) {
    let img = image::RgbImage::from_fn(width, height, |x, y| {
        image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x + y) % 233) as u8])
    });
    img.save_with_format(path, fmt).expect("write test image");
}
