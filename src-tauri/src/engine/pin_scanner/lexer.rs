use super::PinUsageRef;
use crate::engine::board_db::BoardPinRules;
use std::collections::HashMap;

/// Strips `//` and `/* ... */` comments while preserving `\n` characters so line numbers remain 1-based accurate.
pub(super) fn strip_comments_preserving_lines(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    let mut in_block = false;
    let mut in_line = false;
    let mut in_str = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_block {
            if b == b'\n' {
                out.push('\n');
            }
            if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                in_block = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_line {
            if b == b'\n' {
                in_line = false;
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if in_str {
            out.push(b as char);
            if b == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1] as char);
                i += 2;
                continue;
            }
            if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' {
            in_str = true;
            out.push('"');
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() {
            if bytes[i + 1] == b'/' {
                in_line = true;
                i += 2;
                continue;
            }
            if bytes[i + 1] == b'*' {
                in_block = true;
                i += 2;
                continue;
            }
        }
        out.push(b as char);
        i += 1;
    }
    out
}

fn parse_pin_literal(token: &str, rules: &BoardPinRules) -> Option<u16> {
    let t = token.trim();
    if t.is_empty() {
        return None;
    }
    if t == "LED_BUILTIN" {
        return rules.led_builtin;
    }
    if let Ok(n) = t.parse::<u16>() {
        return Some(n);
    }
    if let Some(rest) = t.strip_prefix('A') {
        if let (Some(base), Ok(idx)) = (rules.analog_base, rest.parse::<u16>()) {
            if idx <= 7 {
                return Some(base + idx);
            }
        }
    }
    if let Some(rest) = t.strip_prefix("GPIO_NUM_") {
        if let Ok(n) = rest.parse::<u16>() {
            return Some(n);
        }
    }
    None
}

fn resolve_pin_expr(
    expr: &str,
    constants: &HashMap<String, u16>,
    rules: &BoardPinRules,
) -> Option<(u16, Option<String>)> {
    let trimmed = expr.trim();
    if let Some(pin) = parse_pin_literal(trimmed, rules) {
        let sym = if trimmed == "LED_BUILTIN" || trimmed.starts_with('A') {
            Some(trimmed.to_string())
        } else {
            None
        };
        return Some((pin, sym));
    }
    if let Some(&pin) = constants.get(trimmed) {
        return Some((pin, Some(trimmed.to_string())));
    }
    None
}

pub(super) fn extract_constants(
    clean_src: &str,
    rules: &BoardPinRules,
    constants: &mut HashMap<String, u16>,
) {
    for raw_line in clean_src.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("#define") {
            let parts: Vec<&str> = rest.split_whitespace().collect();
            if parts.len() >= 2 {
                let name = parts[0].trim();
                let val_tok = parts[1].trim_end_matches(';');
                if !name.contains('(') {
                    if let Some(pin) = parse_pin_literal(val_tok, rules) {
                        constants.insert(name.to_string(), pin);
                    }
                }
            }
            continue;
        }

        if line.contains('=') && line.ends_with(';') {
            let before_semi = line.trim_end_matches(';');
            if let Some((lhs, rhs)) = before_semi.split_once('=') {
                let lhs_tokens: Vec<&str> = lhs.split_whitespace().collect();
                if let Some(&var_name) = lhs_tokens.last() {
                    let type_ok = lhs_tokens.iter().any(|t| {
                        matches!(
                            *t,
                            "int"
                                | "uint8_t"
                                | "uint16_t"
                                | "byte"
                                | "char"
                                | "short"
                                | "long"
                                | "auto"
                        )
                    });
                    if type_ok
                        && var_name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_')
                    {
                        if let Some(pin) = parse_pin_literal(rhs.trim(), rules) {
                            constants.insert(var_name.to_string(), pin);
                        }
                    }
                }
            }
        }
    }
}

fn extract_call_args<'a>(line: &'a str, fn_name: &str) -> Vec<Vec<&'a str>> {
    let mut results = Vec::new();
    let mut search_from = 0usize;
    let needle = format!("{}(", fn_name);
    while let Some(pos) = line[search_from..].find(&needle) {
        let abs_pos = search_from + pos;
        if abs_pos > 0 {
            let prev = line.as_bytes()[abs_pos - 1] as char;
            if prev.is_ascii_alphanumeric() || prev == '_' {
                search_from = abs_pos + needle.len();
                continue;
            }
        }
        let args_start = abs_pos + needle.len();
        if let Some(close_rel) = line[args_start..].find(')') {
            let args_slice = &line[args_start..args_start + close_rel];
            let args: Vec<&str> = args_slice.split(',').map(str::trim).collect();
            results.push(args);
            search_from = args_start + close_rel + 1;
        } else {
            break;
        }
    }
    results
}

pub(super) fn scan_source_content(
    rel_file: &str,
    clean_src: &str,
    constants: &HashMap<String, u16>,
    rules: &BoardPinRules,
    usages: &mut Vec<PinUsageRef>,
) {
    for (idx, raw_line) in clean_src.lines().enumerate() {
        let line_no = idx + 1;
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        for args in extract_call_args(line, "pinMode") {
            if args.len() >= 2 {
                if let Some((pin, sym)) = resolve_pin_expr(args[0], constants, rules) {
                    let mode = args[1].trim();
                    let op = if mode == "OUTPUT" {
                        "OUTPUT"
                    } else if mode == "INPUT_PULLUP" {
                        "INPUT_PULLUP"
                    } else {
                        "INPUT"
                    };
                    usages.push(PinUsageRef {
                        pin,
                        label: format!("GPIO {}", pin),
                        operation: op.to_string(),
                        file: rel_file.to_string(),
                        line: line_no,
                        symbol: sym,
                    });
                }
            }
        }

        for (fn_name, op) in [
            ("digitalWrite", "DIGITAL_WRITE"),
            ("digitalRead", "DIGITAL_READ"),
            ("analogRead", "ADC"),
            ("analogWrite", "PWM"),
        ] {
            for args in extract_call_args(line, fn_name) {
                if !args.is_empty() {
                    if let Some((pin, sym)) = resolve_pin_expr(args[0], constants, rules) {
                        usages.push(PinUsageRef {
                            pin,
                            label: format!("GPIO {}", pin),
                            operation: op.to_string(),
                            file: rel_file.to_string(),
                            line: line_no,
                            symbol: sym,
                        });
                    }
                }
            }
        }

        for args in extract_call_args(line, "Wire.begin") {
            if args.len() >= 2 {
                for (arg_idx, role) in [(0, "I2C_SDA"), (1, "I2C_SCL")] {
                    if let Some((pin, sym)) = resolve_pin_expr(args[arg_idx], constants, rules) {
                        usages.push(PinUsageRef {
                            pin,
                            label: format!("GPIO {}", pin),
                            operation: role.to_string(),
                            file: rel_file.to_string(),
                            line: line_no,
                            symbol: sym,
                        });
                    }
                }
            }
        }

        for args in extract_call_args(line, "SPI.begin") {
            if args.len() >= 3 {
                for (i, role) in ["SPI_SCK", "SPI_MISO", "SPI_MOSI", "SPI_SS"]
                    .iter()
                    .enumerate()
                {
                    if let Some(arg) = args.get(i) {
                        if let Some((pin, sym)) = resolve_pin_expr(arg, constants, rules) {
                            usages.push(PinUsageRef {
                                pin,
                                label: format!("GPIO {}", pin),
                                operation: (*role).to_string(),
                                file: rel_file.to_string(),
                                line: line_no,
                                symbol: sym,
                            });
                        }
                    }
                }
            }
        }

        for uart_fn in ["Serial1.begin", "Serial2.begin"] {
            for args in extract_call_args(line, uart_fn) {
                if args.len() >= 4 {
                    for (arg_idx, role) in [(2, "UART_RX"), (3, "UART_TX")] {
                        if let Some(arg) = args.get(arg_idx) {
                            if let Some((pin, sym)) = resolve_pin_expr(arg, constants, rules) {
                                usages.push(PinUsageRef {
                                    pin,
                                    label: format!("GPIO {}", pin),
                                    operation: role.to_string(),
                                    file: rel_file.to_string(),
                                    line: line_no,
                                    symbol: sym,
                                });
                            }
                        }
                    }
                }
            }
        }
    }
}
