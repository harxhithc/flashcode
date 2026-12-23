use serde::Serialize;

/// Canonical domain error enum serialized across the Tauri IPC boundary as
/// `{ "code": "<Variant>", "message": "<details>" }`.
#[derive(Debug, thiserror::Error, Serialize, Clone, PartialEq, Eq)]
#[serde(tag = "code", content = "message")]
pub enum AppError {
    #[error("IO failure: {0}")]
    Io(String),
    #[error("Serial port busy: {0}")]
    PortLocked(String),
    #[error("Toolchain error: {0}")]
    Toolchain(String),
    #[error("Policy violation: {0}")]
    PolicyBlocked(String),
    #[error("Invalid input: {0}")]
    InvalidInput(String),
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("Feature unavailable: {0}")]
    FeatureUnavailable(String),
    #[error("Git error: {0}")]
    Git(String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Keychain error: {0}")]
    Keychain(String),
    #[error("Serialization error: {0}")]
    Serialization(String),
    #[error("Timeout: {0}")]
    Timeout(String),
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        Self::Serialization(err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_error_serializes_with_code_and_message_tags() {
        let err = AppError::PortLocked("/dev/ttyUSB0 held by main".to_string());
        let val = serde_json::to_value(&err).expect("serialize AppError");
        assert_eq!(val["code"], "PortLocked");
        assert_eq!(val["message"], "/dev/ttyUSB0 held by main");
    }

    #[test]
    fn app_error_new_variants_serialize_with_code_and_message_tags() {
        let cases = vec![
            (AppError::Git("dirty tree".into()), "Git", "dirty tree"),
            (
                AppError::Network("dns failed".into()),
                "Network",
                "dns failed",
            ),
            (AppError::Keychain("locked".into()), "Keychain", "locked"),
            (
                AppError::Serialization("bad json".into()),
                "Serialization",
                "bad json",
            ),
            (
                AppError::Timeout("timed out".into()),
                "Timeout",
                "timed out",
            ),
        ];

        for (err, expected_code, expected_msg) in cases {
            let val = serde_json::to_value(&err).expect("serialize AppError variant");
            assert_eq!(val["code"], expected_code);
            assert_eq!(val["message"], expected_msg);
        }
    }
}
