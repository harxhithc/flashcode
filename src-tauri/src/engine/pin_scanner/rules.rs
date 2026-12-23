use super::{PinDiagnostic, PinUsageRef};
use crate::engine::board_db::BoardPinRules;
use std::collections::{HashMap, HashSet};

pub(super) fn evaluate_diagnostics(
    usages: &[PinUsageRef],
    rules: &BoardPinRules,
) -> Vec<PinDiagnostic> {
    let mut diagnostics = Vec::new();
    let mut by_pin: HashMap<u16, Vec<&PinUsageRef>> = HashMap::new();
    for u in usages {
        by_pin.entry(u.pin).or_default().push(u);
    }

    for (&pin, refs) in &by_pin {
        let first = refs[0];

        if rules.flash_internal.contains(&pin) {
            diagnostics.push(PinDiagnostic {
                pin,
                severity: "conflict".to_string(),
                title: "Internal SPI Flash Pin".to_string(),
                message: format!(
                    "GPIO {} is connected to internal SPI flash on {}. Using it causes boot loops or crashes.",
                    pin, rules.family.to_uppercase()
                ),
                file: first.file.clone(),
                line: first.line,
            });
        }

        if rules.input_only.contains(&pin) {
            if let Some(bad_ref) = refs.iter().find(|r| {
                matches!(
                    r.operation.as_str(),
                    "OUTPUT" | "DIGITAL_WRITE" | "PWM" | "I2C_SDA" | "I2C_SCL" | "UART_TX"
                )
            }) {
                diagnostics.push(PinDiagnostic {
                    pin,
                    severity: "conflict".to_string(),
                    title: "Input-Only Pin".to_string(),
                    message: format!(
                        "GPIO {} is hardware input-only on {} and cannot be used for {}.",
                        pin,
                        rules.family.to_uppercase(),
                        bad_ref.operation
                    ),
                    file: bad_ref.file.clone(),
                    line: bad_ref.line,
                });
            }
        }

        let mut distinct_peripherals: HashSet<&str> = HashSet::new();
        for r in refs {
            // Configuring a pin as a GPIO input (or reading it digitally) is
            // compatible with using the same pin for ADC/serial/wire/peripheral
            // reads. Only active output functions and peripheral assignments
            // should participate in peripheral conflict detection.
            let group = match r.operation.as_str() {
                "INPUT" | "INPUT_PULLUP" | "DIGITAL_READ" => continue,
                "OUTPUT" | "DIGITAL_WRITE" => "GPIO",
                "PWM" => "PWM",
                "ADC" => "ADC",
                "I2C_SDA" => "I2C_SDA",
                "I2C_SCL" => "I2C_SCL",
                "SPI_SCK" | "SPI_MISO" | "SPI_MOSI" | "SPI_SS" => "SPI",
                "UART_RX" | "UART_TX" => "UART",
                other => other,
            };
            distinct_peripherals.insert(group);
        }
        if distinct_peripherals.len() > 1 {
            let last = refs[refs.len() - 1];
            diagnostics.push(PinDiagnostic {
                pin,
                severity: "conflict".to_string(),
                title: "Pin Peripheral Conflict".to_string(),
                message: format!(
                    "Pin {} is assigned to multiple incompatible functions ({}).",
                    pin,
                    distinct_peripherals
                        .into_iter()
                        .collect::<Vec<_>>()
                        .join(" + ")
                ),
                file: last.file.clone(),
                line: last.line,
            });
        }

        if rules.strapping.contains(&pin) && !rules.flash_internal.contains(&pin) {
            diagnostics.push(PinDiagnostic {
                pin,
                severity: "warning".to_string(),
                title: "Boot Strapping Pin".to_string(),
                message: format!(
                    "GPIO {} is a {} strapping pin; external pull-ups/downs may affect boot mode.",
                    pin,
                    rules.family.to_uppercase()
                ),
                file: first.file.clone(),
                line: first.line,
            });
        }

        if rules.adc2_wifi_conflict.contains(&pin) {
            if let Some(adc_ref) = refs.iter().find(|r| r.operation == "ADC") {
                diagnostics.push(PinDiagnostic {
                    pin,
                    severity: "warning".to_string(),
                    title: "ADC2 Wi-Fi Conflict".to_string(),
                    message: format!(
                        "GPIO {} is on ADC2, which cannot be used reliably while Wi-Fi is active.",
                        pin
                    ),
                    file: adc_ref.file.clone(),
                    line: adc_ref.line,
                });
            }
        }
    }

    diagnostics.sort_by(|a, b| a.pin.cmp(&b.pin).then_with(|| a.severity.cmp(&b.severity)));
    diagnostics
}
