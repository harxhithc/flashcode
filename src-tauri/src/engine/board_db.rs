/// Canonical embedded board classification, pin rules, memory limits, and toolchain prefixes.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardFamily {
    Esp32S3,
    Esp32S2,
    Esp32C3,
    Esp32C6,
    Esp32H2,
    Esp32C2,
    Esp32,
    Esp8266,
    Rp2040,
    Stm32,
    Avr,
    Samd,
    Teensy,
    Renesas,
    Mbed,
    Other,
}

#[derive(Debug, Clone)]
pub struct BoardPinRules {
    pub family: &'static str,
    pub input_only: &'static [u16],
    pub flash_internal: &'static [u16],
    pub strapping: &'static [u16],
    pub adc2_wifi_conflict: &'static [u16],
    pub led_builtin: Option<u16>,
    pub analog_base: Option<u16>,
}

/// Classifies an Arduino FQBN into its canonical `BoardFamily`.
pub fn classify_fqbn(fqbn: &str) -> BoardFamily {
    let lower = fqbn.to_ascii_lowercase();
    if lower.contains("esp32s3") {
        BoardFamily::Esp32S3
    } else if lower.contains("esp32s2") {
        BoardFamily::Esp32S2
    } else if lower.contains("esp32c3") {
        BoardFamily::Esp32C3
    } else if lower.contains("esp32c6") {
        BoardFamily::Esp32C6
    } else if lower.contains("esp32h2") {
        BoardFamily::Esp32H2
    } else if lower.contains("esp32c2") {
        BoardFamily::Esp32C2
    } else if lower.contains("esp32") {
        BoardFamily::Esp32
    } else if lower.contains("esp8266") {
        BoardFamily::Esp8266
    } else if lower.contains("rp2040") || lower.contains("pico") {
        BoardFamily::Rp2040
    } else if lower.contains("stm32") {
        BoardFamily::Stm32
    } else if lower.contains("teensy") {
        BoardFamily::Teensy
    } else if lower.contains("samd") {
        BoardFamily::Samd
    } else if lower.contains("renesas") {
        BoardFamily::Renesas
    } else if lower.contains("mbed") {
        BoardFamily::Mbed
    } else if lower.contains("avr") {
        BoardFamily::Avr
    } else {
        BoardFamily::Other
    }
}

/// Derives a user-facing board family label for UI grouping (used by `toolchain/boards/engine.rs`).
pub fn derive_board_family(fqbn: &str, name: &str) -> String {
    let l_f = fqbn.to_ascii_lowercase();
    let l_n = name.to_ascii_lowercase();
    if l_f.starts_with("esp32:") || l_n.contains("esp32") {
        "ESP32".to_string()
    } else if l_f.starts_with("arduino:avr")
        || (l_f.starts_with("arduino:") && !l_f.contains("esp32"))
        || l_n.contains("arduino")
    {
        "Arduino".to_string()
    } else if l_f.starts_with("esp8266:") || l_n.contains("esp8266") || l_n.contains("nodemcu") {
        "ESP8266".to_string()
    } else if l_f.contains("rp2040") || l_n.contains("rp2040") || l_n.contains("pico") {
        "RP2040".to_string()
    } else if l_f.contains("stm32") || l_n.contains("stm32") {
        "STM32".to_string()
    } else if l_f.contains("samd") || l_n.contains("samd") {
        "SAMD".to_string()
    } else if l_f.contains("teensy") || l_n.contains("teensy") {
        "Teensy".to_string()
    } else {
        "Other".to_string()
    }
}

/// Extracts the architecture segment (`<vendor>:<arch>:<board>`) from an FQBN.
pub fn derive_board_architecture(fqbn: &str) -> String {
    let mut parts = fqbn.split(':');
    let _vendor = parts.next();
    match parts.next() {
        Some(arch) if !arch.is_empty() => arch.to_string(),
        _ => "embedded".to_string(),
    }
}

/// Returns static pin/electrical safety rules for a given FQBN.
pub fn rules_for_fqbn(fqbn: &str) -> BoardPinRules {
    let lower = fqbn.to_ascii_lowercase();
    match classify_fqbn(fqbn) {
        BoardFamily::Esp32S3 => BoardPinRules {
            family: "esp32s3",
            input_only: &[],
            flash_internal: &[26, 27, 28, 29, 30, 31, 32],
            strapping: &[0, 3, 45, 46],
            adc2_wifi_conflict: &[11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
            led_builtin: Some(48),
            analog_base: None,
        },
        BoardFamily::Esp32
        | BoardFamily::Esp32S2
        | BoardFamily::Esp32C3
        | BoardFamily::Esp32C6
        | BoardFamily::Esp32H2
        | BoardFamily::Esp32C2 => BoardPinRules {
            family: "esp32",
            input_only: &[34, 35, 36, 39],
            flash_internal: &[6, 7, 8, 9, 10, 11],
            strapping: &[0, 2, 12, 15],
            adc2_wifi_conflict: &[0, 2, 4, 12, 13, 14, 15, 25, 26, 27],
            led_builtin: Some(2),
            analog_base: None,
        },
        BoardFamily::Esp8266 => BoardPinRules {
            family: "esp8266",
            input_only: &[],
            flash_internal: &[6, 7, 8, 9, 10, 11],
            strapping: &[0, 2, 15],
            adc2_wifi_conflict: &[],
            led_builtin: Some(2),
            analog_base: None,
        },
        BoardFamily::Rp2040 => BoardPinRules {
            family: "rp2040",
            input_only: &[],
            flash_internal: &[],
            strapping: &[],
            adc2_wifi_conflict: &[],
            led_builtin: Some(25),
            analog_base: Some(26),
        },
        BoardFamily::Stm32 => BoardPinRules {
            family: "stm32",
            input_only: &[],
            flash_internal: &[],
            strapping: &[],
            adc2_wifi_conflict: &[],
            led_builtin: Some(13),
            analog_base: None,
        },
        _ if lower.contains("arduino:avr:uno")
            || lower.contains("arduino:avr:nano")
            || lower.is_empty() =>
        {
            BoardPinRules {
                family: "uno",
                input_only: &[],
                flash_internal: &[],
                strapping: &[],
                adc2_wifi_conflict: &[],
                led_builtin: Some(13),
                analog_base: Some(14),
            }
        }
        _ => BoardPinRules {
            family: "generic",
            input_only: &[],
            flash_internal: &[],
            strapping: &[],
            adc2_wifi_conflict: &[],
            led_builtin: Some(13),
            analog_base: None,
        },
    }
}

/// Returns `(flash_limit_bytes, ram_limit_bytes)` for common embedded boards/FQBNs.
pub fn estimate_board_limits(fqbn: &str) -> (Option<u64>, Option<u64>) {
    let lower = fqbn.to_ascii_lowercase();
    if lower.starts_with("arduino:avr:uno") || lower.starts_with("arduino:avr:nano") {
        (Some(32_256), Some(2_048))
    } else if lower.starts_with("arduino:avr:mega") {
        (Some(253_952), Some(8_192))
    } else if lower.starts_with("arduino:avr:leonardo") || lower.starts_with("arduino:avr:micro") {
        (Some(28_672), Some(2_560))
    } else if lower.contains("teensy:avr:teensy40") {
        (Some(2_031_616), Some(1_048_576))
    } else if lower.contains("teensy:avr:teensy41") {
        (Some(8_126_464), Some(1_048_576))
    } else {
        match classify_fqbn(fqbn) {
            BoardFamily::Esp32S3 => (Some(3_342_336), Some(524_288)),
            BoardFamily::Esp32C3 | BoardFamily::Esp32C6 => (Some(1_310_720), Some(409_600)),
            BoardFamily::Esp32
            | BoardFamily::Esp32S2
            | BoardFamily::Esp32H2
            | BoardFamily::Esp32C2 => (Some(1_310_720), Some(327_680)),
            BoardFamily::Esp8266 => (Some(1_044_464), Some(81_920)),
            BoardFamily::Rp2040 => (Some(2_093_056), Some(270_336)),
            BoardFamily::Stm32 if lower.contains("f1") => (Some(65_536), Some(20_480)),
            BoardFamily::Stm32 if lower.contains("f4") => (Some(524_288), Some(98_304)),
            _ => (None, None),
        }
    }
}

/// Returns candidate binutils tool prefixes for a given Arduino FQBN (most specific first).
pub fn tool_prefixes_for_fqbn(fqbn: &str) -> Vec<&'static str> {
    match classify_fqbn(fqbn) {
        BoardFamily::Esp32S3 => vec![
            "xtensa-esp32s3-elf-",
            "xtensa-esp-elf-",
            "xtensa-esp32-elf-",
        ],
        BoardFamily::Esp32S2 => vec![
            "xtensa-esp32s2-elf-",
            "xtensa-esp-elf-",
            "xtensa-esp32-elf-",
        ],
        BoardFamily::Esp32C3
        | BoardFamily::Esp32C6
        | BoardFamily::Esp32H2
        | BoardFamily::Esp32C2 => {
            vec!["riscv32-esp-elf-"]
        }
        BoardFamily::Esp32 => vec!["xtensa-esp32-elf-", "xtensa-esp-elf-"],
        BoardFamily::Esp8266 => vec!["xtensa-lx106-elf-"],
        BoardFamily::Avr => vec!["avr-"],
        BoardFamily::Rp2040
        | BoardFamily::Stm32
        | BoardFamily::Samd
        | BoardFamily::Mbed
        | BoardFamily::Renesas
        | BoardFamily::Teensy => vec!["arm-none-eabi-"],
        BoardFamily::Other => vec![
            "xtensa-esp32-elf-",
            "xtensa-esp32s3-elf-",
            "riscv32-esp-elf-",
            "arm-none-eabi-",
            "avr-",
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_common_fqbns() {
        assert_eq!(classify_fqbn("esp32:esp32:esp32s3"), BoardFamily::Esp32S3);
        assert_eq!(classify_fqbn("esp32:esp32:esp32c3"), BoardFamily::Esp32C3);
        assert_eq!(classify_fqbn("arduino:avr:uno"), BoardFamily::Avr);
        assert_eq!(classify_fqbn("rp2040:rp2040:rpipico"), BoardFamily::Rp2040);
    }

    #[test]
    fn derives_family_and_architecture() {
        assert_eq!(
            derive_board_family("esp32:esp32:esp32", "ESP32 Dev Module"),
            "ESP32"
        );
        assert_eq!(
            derive_board_family("arduino:avr:uno", "Arduino Uno"),
            "Arduino"
        );
        assert_eq!(derive_board_architecture("esp32:esp32:esp32"), "esp32");
        assert_eq!(derive_board_architecture("invalid"), "embedded");
    }

    #[test]
    fn estimates_board_limits_for_known_targets() {
        assert_eq!(
            estimate_board_limits("arduino:avr:uno"),
            (Some(32_256), Some(2_048))
        );
        assert_eq!(
            estimate_board_limits("esp32:esp32:esp32"),
            (Some(1_310_720), Some(327_680))
        );
        assert_eq!(
            estimate_board_limits("esp32:esp32:esp32s3"),
            (Some(3_342_336), Some(524_288))
        );
        assert_eq!(estimate_board_limits("custom:unknown:board"), (None, None));
    }
}
