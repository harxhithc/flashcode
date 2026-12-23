// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

mod dispatch;
mod envelope;
mod patch;

use std::fs;
use std::path::PathBuf;

pub(super) fn create_temp_sketch_dir(prefix: &str) -> PathBuf {
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("flashcode_{}_{}", prefix, unique));
    fs::create_dir_all(&dir).expect("create temp sketch dir");
    dir
}
