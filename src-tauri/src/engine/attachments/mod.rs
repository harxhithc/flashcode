// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

mod ingest;
mod store;

pub use crate::extensions::{AttachmentChunk, ProcessedAttachment};
pub use store::{rank_chunks_bm25, AttachmentStore};

#[cfg(test)]
mod tests;
