// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

#[path = "agent_harness_phase4/capabilities.rs"]
pub(crate) mod capabilities;
#[cfg(feature = "proprietary")]
mod common;
#[path = "agent_harness_phase4/context.rs"]
mod context;
#[cfg(feature = "proprietary")]
#[path = "agent_harness_phase4/tools.rs"]
mod tools;

#[cfg(feature = "proprietary")]
pub(crate) fn unique_temp_dir(label: &str) -> std::path::PathBuf {
    common::unique_temp_dir(&format!("flashcode_phase4_{label}"))
}
