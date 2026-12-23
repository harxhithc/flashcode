pub mod ai;
pub mod build;
pub mod fs;
pub mod fs_dialogs;
pub mod git;
pub mod governance;
pub mod libraries;
pub mod serial;
pub mod toolchain;

pub use ai::*;
pub use build::*;
pub use governance::*;
pub use libraries::*;
pub use serial::*;
pub use toolchain::*;

use crate::engine::error::AppError;

pub(crate) fn map_policy_or_err(err: String, default: fn(String) -> AppError) -> AppError {
    if err.contains("Air-Gapped")
        || err.contains("Blocked by")
        || err.contains("Governance policy")
        || err.contains("locked by your system administrator")
    {
        AppError::PolicyBlocked(err)
    } else {
        default(err)
    }
}

pub(crate) fn percent_encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encode_query_component_escapes_special_chars() {
        assert_eq!(
            percent_encode_query_component("/tmp/my sketch/test&1.ino"),
            "%2Ftmp%2Fmy%20sketch%2Ftest%261.ino"
        );
    }
}
