use crate::engine::board_db::tool_prefixes_for_fqbn;
use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::process::{run_captured, ProcessSpec};
use crate::engine::toolchain::state::compute_packages_tools_digest;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

type ToolCacheEntry = (String, Option<OsString>, Option<PathBuf>);
type ToolCacheMap = HashMap<(Vec<&'static str>, String), ToolCacheEntry>;
static TOOL_LOOKUP_CACHE: OnceLock<Mutex<ToolCacheMap>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecodedFrame {
    pub address: String,
    pub function_name: String,
    pub file_path: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

fn search_binary_recursive(dir: &Path, target_name: &str, depth: usize) -> Option<PathBuf> {
    if depth > 5 || !dir.is_dir() {
        return None;
    }
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if path.file_name().and_then(|n| n.to_str()) == Some(target_name) {
                return Some(path);
            }
        } else if path.is_dir() {
            if let Some(found) = search_binary_recursive(&path, target_name, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

/// Locates an architecture-matching GNU binutils tool (e.g., `addr2line`, `size`, `nm`)
/// from Arduino packages/tools directories or system `PATH`.
pub fn find_arduino_tool(fqbn: &str, tool_name: &str) -> Option<PathBuf> {
    let prefixes = tool_prefixes_for_fqbn(fqbn);
    let key = (prefixes.clone(), tool_name.to_string());
    let tools_digest = compute_packages_tools_digest();
    let path_var = std::env::var_os("PATH");
    let cache = TOOL_LOOKUP_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_digest, cached_path_var, cached_result)) = guard.get(&key) {
            if *cached_digest == tools_digest
                && *cached_path_var == path_var
                && cached_result.as_ref().is_none_or(|p| p.is_file())
            {
                return cached_result.clone();
            }
        }
    }

    let found = find_arduino_tool_uncached(&prefixes, tool_name, path_var.as_deref());
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, (tools_digest, path_var, found.clone()));
    }
    found
}

fn find_arduino_tool_uncached(
    prefixes: &[&str],
    tool_name: &str,
    path_var: Option<&std::ffi::OsStr>,
) -> Option<PathBuf> {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let mut candidate_names: Vec<String> = prefixes
        .iter()
        .map(|prefix| format!("{}{}{}", prefix, tool_name, ext))
        .collect();
    candidate_names.push(format!("{}{}", tool_name, ext));

    // 1. Search Arduino packages/<vendor>/tools directories
    for data_dir in resolve_arduino_data_dirs() {
        let packages_dir = data_dir.join("packages");
        if !packages_dir.is_dir() {
            continue;
        }
        if let Ok(vendors) = std::fs::read_dir(&packages_dir) {
            for vendor in vendors.flatten() {
                let tools_dir = vendor.path().join("tools");
                if !tools_dir.is_dir() {
                    continue;
                }
                for name in &candidate_names {
                    if let Some(found) = search_binary_recursive(&tools_dir, name, 0) {
                        return Some(found);
                    }
                }
            }
        }
    }

    // 2. Search PATH
    if let Some(path_var) = path_var {
        for name in &candidate_names {
            for dir in std::env::split_paths(path_var) {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

/// Parses `addr2line -e <elf> -f -C -p <addrs...>` output lines into `DecodedFrame`s.
pub fn parse_addr2line_output(addresses: &[String], stdout: &str) -> Vec<DecodedFrame> {
    let lines: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();

    addresses
        .iter()
        .enumerate()
        .map(|(idx, addr)| {
            let raw_line = lines.get(idx).copied().unwrap_or("?? at ??:0");
            parse_single_addr2line_line(addr, raw_line)
        })
        .collect()
}

fn parse_single_addr2line_line(address: &str, raw_line: &str) -> DecodedFrame {
    // Typical `addr2line -f -C -p` format:
    // `loop() at /home/user/sketch/sketch.ino:42`
    // `foo() at /path/file.cpp:10:5 (discriminator 2)`
    // `?? at ??:0`
    let (func_part, loc_part) = if let Some((f, l)) = raw_line.split_once(" at ") {
        (f.trim(), l.trim())
    } else {
        (raw_line.trim(), "??:0")
    };

    // Strip trailing `(discriminator N)` if present
    let loc_clean = if let Some(idx) = loc_part.find(" (discriminator") {
        loc_part[..idx].trim()
    } else {
        loc_part
    };

    let mut file_path: Option<String> = None;
    let mut line: Option<u32> = None;
    let mut column: Option<u32> = None;

    if loc_clean != "??:0" && loc_clean != "??:?" {
        // Parse from right to handle Windows `C:\path\file.cpp:12` cleanly
        let parts: Vec<&str> = loc_clean.rsplitn(3, ':').collect();
        match parts.as_slice() {
            [maybe_col, maybe_line, path]
                if maybe_col.chars().all(|c| c.is_ascii_digit())
                    && maybe_line.chars().all(|c| c.is_ascii_digit()) =>
            {
                let l_num = maybe_line.parse::<u32>().ok().filter(|&n| n > 0);
                let c_num = maybe_col.parse::<u32>().ok().filter(|&n| n > 0);
                if *path != "??" && !path.is_empty() {
                    file_path = Some((*path).to_string());
                }
                line = l_num;
                column = c_num;
            }
            [maybe_line, rest @ ..] if maybe_line.chars().all(|c| c.is_ascii_digit()) => {
                let path = rest.join(":");
                let l_num = maybe_line.parse::<u32>().ok().filter(|&n| n > 0);
                if path != "??" && !path.is_empty() {
                    file_path = Some(path);
                }
                line = l_num;
            }
            _ => {
                if loc_clean != "??" && !loc_clean.is_empty() {
                    file_path = Some(loc_clean.to_string());
                }
            }
        }
    }

    DecodedFrame {
        address: address.to_string(),
        function_name: if func_part.is_empty() {
            "??".to_string()
        } else {
            func_part.to_string()
        },
        file_path,
        line,
        column,
    }
}

pub async fn decode_backtrace_addresses(
    fqbn: String,
    elf_path: String,
    addresses: Vec<String>,
) -> Result<Vec<DecodedFrame>, String> {
    if addresses.is_empty() {
        return Ok(Vec::new());
    }

    let elf = Path::new(&elf_path);
    if !elf.is_file() {
        return Err(format!(
            "Compiled ELF artifact not found at '{}'. Compile the sketch first.",
            elf_path
        ));
    }

    let fqbn_for_tool = fqbn.clone();
    let addr2line = tokio::task::spawn_blocking(move || find_arduino_tool(&fqbn_for_tool, "addr2line"))
        .await
        .ok()
        .flatten()
        .ok_or_else(|| {
            format!(
                "Could not locate addr2line tool for '{}'. Ensure the board core toolchain is installed.",
                fqbn
            )
        })?;

    let mut spec = ProcessSpec::new(&addr2line)
        .arg("-e")
        .arg(elf)
        .args(["-f", "-C", "-p"])
        .timeout(Duration::from_secs(5));
    for addr in &addresses {
        let clean = addr.trim();
        if !clean.is_empty() {
            spec = spec.arg(clean);
        }
    }

    let output = run_captured(spec).await.map_err(|e| match e {
        crate::engine::error::AppError::Timeout(_) => {
            "addr2line timed out after 5 seconds".to_string()
        }
        other => format!("Failed to execute {}: {}", addr2line.display(), other),
    })?;

    if !output.success {
        let stderr = output.stderr.trim().to_string();
        return Err(if stderr.is_empty() {
            format!("addr2line failed with status {:?}", output.exit_code)
        } else {
            stderr
        });
    }

    Ok(parse_addr2line_output(&addresses, &output.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_expected_tool_prefixes_by_fqbn() {
        assert_eq!(
            tool_prefixes_for_fqbn("esp32:esp32:esp32")[0],
            "xtensa-esp32-elf-"
        );
        assert_eq!(
            tool_prefixes_for_fqbn("esp32:esp32:esp32s3")[0],
            "xtensa-esp32s3-elf-"
        );
        assert_eq!(
            tool_prefixes_for_fqbn("esp32:esp32:esp32c3")[0],
            "riscv32-esp-elf-"
        );
        assert_eq!(
            tool_prefixes_for_fqbn("rp2040:rp2040:rpipico")[0],
            "arm-none-eabi-"
        );
        assert_eq!(tool_prefixes_for_fqbn("arduino:avr:uno")[0], "avr-");
    }

    #[test]
    fn parses_addr2line_output_with_windows_and_unix_paths() {
        let addrs = vec![
            "0x400d1234".to_string(),
            "0x400d5678".to_string(),
            "0x40000000".to_string(),
        ];
        let stdout = "\
loop() at /home/user/Arduino/CrashTest/CrashTest.ino:42
triggerFault(int) at C:\\Users\\Dev\\sketch\\fault.cpp:18:7 (discriminator 2)
?? at ??:0
";
        let frames = parse_addr2line_output(&addrs, stdout);
        assert_eq!(frames.len(), 3);

        assert_eq!(frames[0].address, "0x400d1234");
        assert_eq!(frames[0].function_name, "loop()");
        assert_eq!(
            frames[0].file_path.as_deref(),
            Some("/home/user/Arduino/CrashTest/CrashTest.ino")
        );
        assert_eq!(frames[0].line, Some(42));
        assert_eq!(frames[0].column, None);

        assert_eq!(frames[1].function_name, "triggerFault(int)");
        assert_eq!(
            frames[1].file_path.as_deref(),
            Some("C:\\Users\\Dev\\sketch\\fault.cpp")
        );
        assert_eq!(frames[1].line, Some(18));
        assert_eq!(frames[1].column, Some(7));

        assert_eq!(frames[2].function_name, "??");
        assert_eq!(frames[2].file_path, None);
        assert_eq!(frames[2].line, None);
    }
}
