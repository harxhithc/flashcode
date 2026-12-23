use crate::engine::backtrace::find_arduino_tool;
use crate::engine::board_db::estimate_board_limits;
use crate::engine::perf_trace;
use crate::engine::process::{run_captured, ProcessSpec};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySymbolEntry {
    pub name: String,
    pub section: String,
    pub size_bytes: u64,
    pub kind: String, // "flash" | "ram" | "other"
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryReport {
    pub fqbn: String,
    pub elf_path: String,
    pub text_bytes: u64,
    pub data_bytes: u64,
    pub bss_bytes: u64,
    pub flash_used_bytes: u64,
    pub ram_used_bytes: u64,
    pub flash_limit_bytes: Option<u64>,
    pub ram_limit_bytes: Option<u64>,
    pub flash_percent: Option<f64>,
    pub ram_percent: Option<f64>,
    pub top_consumers: Vec<MemorySymbolEntry>,
}

/// Parses Berkeley `size` output (`text data bss dec hex filename`).
pub fn parse_size_output(stdout: &str) -> Result<(u64, u64, u64), String> {
    for line in stdout.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() >= 4 {
            if let (Ok(text), Ok(data), Ok(bss)) = (
                cols[0].parse::<u64>(),
                cols[1].parse::<u64>(),
                cols[2].parse::<u64>(),
            ) {
                return Ok((text, data, bss));
            }
        }
    }
    Err("Unable to parse text/data/bss columns from size output".to_string())
}

/// Parses `nm --print-size --size-sort -C` output into top memory consumers.
pub fn parse_nm_output(stdout: &str, limit: usize) -> Vec<MemorySymbolEntry> {
    let mut entries = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: `<addr> <size_hex> <type_char> <symbol_name>`
        let parts: Vec<&str> = trimmed.splitn(4, char::is_whitespace).collect();
        if parts.len() < 4 {
            continue;
        }
        let size_bytes = match u64::from_str_radix(parts[1].trim(), 16) {
            Ok(v) if v > 0 => v,
            _ => continue,
        };
        let sym_type = parts[2].trim();
        let name = parts[3].trim();
        if name.is_empty() {
            continue;
        }

        let (section, kind) = match sym_type {
            "T" | "t" | "W" | "w" => (".text".to_string(), "flash".to_string()),
            "R" | "r" => (".rodata".to_string(), "flash".to_string()),
            "D" | "d" | "G" | "g" => (".data".to_string(), "ram".to_string()),
            "B" | "b" | "S" | "s" => (".bss".to_string(), "ram".to_string()),
            other => (other.to_string(), "other".to_string()),
        };

        entries.push(MemorySymbolEntry {
            name: name.to_string(),
            section,
            size_bytes,
            kind,
        });
    }

    entries.sort_by_key(|a| std::cmp::Reverse(a.size_bytes));
    entries.truncate(limit);
    entries
}

pub async fn analyze_firmware_memory(
    elf_path: String,
    fqbn: String,
) -> Result<MemoryReport, String> {
    let elf = Path::new(&elf_path);
    if !elf.is_file() {
        return Err(format!("ELF artifact not found at '{}'", elf_path));
    }

    let fqbn_for_size = fqbn.clone();
    let size_find_span = perf_trace::SpanGuard::start("compile.mem_analyze_tool_find", "compile");
    let size_bin_opt =
        tokio::task::spawn_blocking(move || find_arduino_tool(&fqbn_for_size, "size"))
            .await
            .ok()
            .flatten();
    size_find_span.finish(json!({ "tool": "size", "found": size_bin_opt.is_some() }));
    let size_bin =
        size_bin_opt.ok_or_else(|| format!("Could not locate 'size' binary for '{}'", fqbn))?;

    let size_exec_span = perf_trace::SpanGuard::start("compile.mem_analyze_exec", "compile");
    let size_out = run_captured(
        ProcessSpec::new(&size_bin)
            .arg(elf)
            .timeout(Duration::from_secs(5)),
    )
    .await
    .map_err(|e| match e {
        crate::engine::error::AppError::Timeout(_) => "size command timed out".to_string(),
        other => format!("Failed to run {}: {}", size_bin.display(), other),
    });
    size_exec_span
        .finish(json!({ "tool": "size", "success": size_out.as_ref().is_ok_and(|o| o.success) }));
    let size_out = size_out?;

    if !size_out.success {
        return Err(size_out.stderr.trim().to_string());
    }

    let (text_bytes, data_bytes, bss_bytes) = parse_size_output(&size_out.stdout)?;
    let flash_used_bytes = text_bytes.saturating_add(data_bytes);
    let ram_used_bytes = data_bytes.saturating_add(bss_bytes);
    let (flash_limit_bytes, ram_limit_bytes) = estimate_board_limits(&fqbn);

    let flash_percent = flash_limit_bytes
        .filter(|&lim| lim > 0)
        .map(|lim| ((flash_used_bytes as f64 / lim as f64) * 1000.0).round() / 10.0);
    let ram_percent = ram_limit_bytes
        .filter(|&lim| lim > 0)
        .map(|lim| ((ram_used_bytes as f64 / lim as f64) * 1000.0).round() / 10.0);

    let mut top_consumers = Vec::new();
    let fqbn_for_nm = fqbn.clone();
    let nm_find_span = perf_trace::SpanGuard::start("compile.mem_analyze_tool_find", "compile");
    let nm_bin_opt = tokio::task::spawn_blocking(move || find_arduino_tool(&fqbn_for_nm, "nm"))
        .await
        .ok()
        .flatten();
    nm_find_span.finish(json!({ "tool": "nm", "found": nm_bin_opt.is_some() }));
    if let Some(nm_bin) = nm_bin_opt {
        let nm_exec_span = perf_trace::SpanGuard::start("compile.mem_analyze_exec", "compile");
        let nm_res = run_captured(
            ProcessSpec::new(&nm_bin)
                .args(["--print-size", "--size-sort", "-C"])
                .arg(elf)
                .timeout(Duration::from_secs(5)),
        )
        .await;
        let nm_ok = nm_res.as_ref().is_ok_and(|o| o.success);
        nm_exec_span.finish(json!({ "tool": "nm", "success": nm_ok }));
        if let Ok(nm_out) = nm_res {
            if nm_out.success {
                top_consumers = parse_nm_output(&nm_out.stdout, 25);
            }
        }
    }

    Ok(MemoryReport {
        fqbn,
        elf_path,
        text_bytes,
        data_bytes,
        bss_bytes,
        flash_used_bytes,
        ram_used_bytes,
        flash_limit_bytes,
        ram_limit_bytes,
        flash_percent,
        ram_percent,
        top_consumers,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_berkeley_size_output_accurately() {
        let stdout = "\
   text\t   data\t    bss\t    dec\t    hex\tfilename
 245120\t  12480\t  31200\t 288800\t  46820\t/tmp/build/sketch.ino.elf
";
        let (text, data, bss) = parse_size_output(stdout).unwrap();
        assert_eq!(text, 245_120);
        assert_eq!(data, 12_480);
        assert_eq!(bss, 31_200);
    }

    #[test]
    fn parses_nm_symbols_sorts_descending_and_caps_limit() {
        let stdout = "\
400d1000 00000100 T setup()
3ffb0010 00000800 B rx_buffer
400d2000 00001200 R lookup_table
3ffb0810 00000040 D config_state
";
        let entries = parse_nm_output(stdout, 3);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].name, "lookup_table");
        assert_eq!(entries[0].size_bytes, 0x1200);
        assert_eq!(entries[0].kind, "flash");
        assert_eq!(entries[1].name, "rx_buffer");
        assert_eq!(entries[1].kind, "ram");
        assert_eq!(entries[2].name, "setup()");
    }
}
