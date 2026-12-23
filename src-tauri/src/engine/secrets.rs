use keyring::Entry;

pub const KEYRING_SERVICE: &str = "com.flashcode.ide";

pub const KNOWN_PROVIDERS: &[&str] = &[
    "groq",
    "gemini",
    "openai",
    "claude",
    "anthropic",
    "nvidia",
    "ollama",
    "lmstudio",
    "openrouter",
    "custom",
];

/// Validates and normalizes a provider identifier for keyring storage.
pub fn normalize_provider(provider: &str) -> Result<String, String> {
    let normalized = provider.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return Err("Provider identifier cannot be empty.".to_string());
    }
    if !normalized
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(format!("Invalid provider identifier: '{}'", provider));
    }
    Ok(normalized)
}

fn entry_for(provider: &str) -> Result<Entry, String> {
    let user = normalize_provider(provider)?;
    Entry::new(KEYRING_SERVICE, &user)
        .map_err(|e| format!("Failed to access OS keychain for '{}': {}", user, e))
}

fn format_keychain_error(action: &str, err: &keyring::Error) -> String {
    let base = format!("Failed to {} OS keychain: {}", action, err);
    if cfg!(target_os = "linux") {
        let lower = err.to_string().to_ascii_lowercase();
        if lower.contains("dbus")
            || lower.contains("secret")
            || lower.contains("keyring")
            || lower.contains("no such interface")
        {
            return format!(
                "{} (Ensure a Secret Service daemon such as GNOME Keyring or KWallet is running and unlocked.)",
                base
            );
        }
    }
    base
}

/// Stores an API key (or serialized key list) in the native OS credential manager.
/// If `api_key` is blank, any existing entry for `provider` is deleted.
pub fn set_api_key(provider: String, api_key: String) -> Result<(), String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return delete_api_key(provider);
    }
    let entry = entry_for(&provider)?;
    entry
        .set_password(trimmed)
        .map_err(|e| format_keychain_error("save API key to", &e))
}

/// Retrieves an API key from the native OS credential manager, returning `None` if absent.
pub fn get_api_key(provider: String) -> Result<Option<String>, String> {
    let entry = entry_for(&provider)?;
    match entry.get_password() {
        Ok(secret) => {
            let trimmed = secret.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format_keychain_error("read API key from", &e)),
    }
}

/// Deletes an API key from the native OS credential manager (idempotent if absent).
pub fn delete_api_key(provider: String) -> Result<(), String> {
    let entry = entry_for(&provider)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete API key from OS keychain: {}", e)),
    }
}

/// Returns the list of known provider IDs that currently have a non-empty secret stored
/// in the OS credential manager, without exposing raw secret values.
pub fn list_configured_providers() -> Result<Vec<String>, String> {
    let mut configured = Vec::new();
    for &provider in KNOWN_PROVIDERS {
        match get_api_key(provider.to_string()) {
            Ok(Some(_)) => configured.push(provider.to_string()),
            Ok(None) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(configured)
}

/// Builds a deduplicated, normalized list of OS keyring account names owned by FlashCode.
pub fn collect_purge_secret_accounts(extra_accounts: &[String]) -> Vec<String> {
    let mut accounts: Vec<String> = Vec::new();
    for &known in KNOWN_PROVIDERS {
        let s = known.to_string();
        if !accounts.contains(&s) {
            accounts.push(s);
        }
    }
    if !accounts.iter().any(|a| a == "github") {
        accounts.push("github".to_string());
    }
    for raw in extra_accounts {
        if let Ok(norm) = normalize_provider(raw) {
            if !accounts.contains(&norm) {
                accounts.push(norm);
            }
        }
    }
    accounts
}

/// Best-effort probe of FlashCode keyring accounts (AI providers + GitHub token) for uninstall preview.
pub fn detect_configured_secret_accounts() -> Vec<String> {
    let mut found = Vec::new();
    for account in collect_purge_secret_accounts(&[]) {
        if matches!(get_api_key(account.clone()), Ok(Some(_))) {
            found.push(account);
        }
    }
    found
}

/// Deletes all FlashCode-owned credentials from the OS keyring / Credential Manager.
/// Never fails uninstall if the keyring daemon is unavailable; deletes every known key
/// plus performs a best-effort OS service sweep for dynamic keys (e.g. `ota.*`).
pub fn purge_all_app_secrets(extra_accounts: &[String]) {
    for account in collect_purge_secret_accounts(extra_accounts) {
        let _ = delete_api_key(account);
    }

    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("secret-tool")
            .args(["clear", "service", KEYRING_SERVICE])
            .output();
    }

    #[cfg(target_os = "macos")]
    {
        for _ in 0..32 {
            match std::process::Command::new("security")
                .args(["delete-generic-password", "-s", KEYRING_SERVICE])
                .output()
            {
                Ok(out) if out.status.success() => continue,
                _ => break,
            }
        }
    }

    #[cfg(windows)]
    {
        // Locale-independent sweep via Win32 Credential Manager API (`keyring` stores `<user>.<service>`).
        use crate::engine::platform::to_wide_null;
        use windows_sys::Win32::Security::Credentials::{
            CredDeleteW, CredEnumerateW, CredFree, CREDENTIALW, CRED_TYPE_GENERIC,
        };
        let suffix = format!(".{}", KEYRING_SERVICE).to_ascii_lowercase();
        let filter = to_wide_null(&format!("*.{}", KEYRING_SERVICE));
        unsafe {
            let mut count = 0u32;
            let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
            if CredEnumerateW(filter.as_ptr(), 0, &mut count, &mut creds) != 0 && !creds.is_null() {
                let slice = std::slice::from_raw_parts(creds, count as usize);
                for &cred_ptr in slice {
                    if cred_ptr.is_null() {
                        continue;
                    }
                    let cred = &*cred_ptr;
                    if cred.Type != CRED_TYPE_GENERIC || cred.TargetName.is_null() {
                        continue;
                    }
                    let mut len = 0usize;
                    while *cred.TargetName.add(len) != 0 {
                        len += 1;
                    }
                    let name =
                        String::from_utf16_lossy(std::slice::from_raw_parts(cred.TargetName, len));
                    if name.to_ascii_lowercase().ends_with(&suffix) {
                        let target_w = to_wide_null(&name);
                        let _ = CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0);
                    }
                }
                CredFree(creds as *const core::ffi::c_void);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_valid_provider_ids() {
        assert_eq!(normalize_provider(" Groq ").unwrap(), "groq");
        assert_eq!(normalize_provider("nvidia_nim").unwrap(), "nvidia_nim");
        assert_eq!(normalize_provider("my-custom.v1").unwrap(), "my-custom.v1");
    }

    #[test]
    fn rejects_empty_or_invalid_provider_ids() {
        assert!(normalize_provider("").is_err());
        assert!(normalize_provider("   ").is_err());
        assert!(normalize_provider("groq/bad").is_err());
        assert!(normalize_provider("bad key").is_err());
    }

    #[test]
    fn known_providers_include_core_presets() {
        for expected in [
            "groq",
            "gemini",
            "openai",
            "claude",
            "anthropic",
            "nvidia",
            "openrouter",
        ] {
            assert!(
                KNOWN_PROVIDERS.contains(&expected),
                "Missing expected provider '{}'",
                expected
            );
        }
    }

    #[test]
    fn collect_purge_secret_accounts_deduplicates_and_includes_github_and_custom() {
        let accounts = collect_purge_secret_accounts(&[
            " Groq ".to_string(),
            "my-custom-llm".to_string(),
            "bad/account".to_string(),
            "ota.esp32-ota.local_3232".to_string(),
        ]);
        assert!(accounts.contains(&"groq".to_string()));
        assert!(accounts.contains(&"github".to_string()));
        assert!(accounts.contains(&"my-custom-llm".to_string()));
        assert!(accounts.contains(&"ota.esp32-ota.local_3232".to_string()));
        assert!(!accounts.contains(&"bad/account".to_string()));
        assert_eq!(accounts.iter().filter(|a| a.as_str() == "groq").count(), 1);
    }
}
