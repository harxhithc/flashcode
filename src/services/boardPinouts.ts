import { detectBoardFamily, type BoardFamily } from "./fqbn.ts";

export type { BoardFamily };

export type PinCapability =
  | "GPIO"
  | "ADC"
  | "PWM"
  | "I2C"
  | "SPI"
  | "UART"
  | "DAC"
  | "TOUCH"
  | "BOOT"
  | "FLASH"
  | "INPUT_ONLY";

export interface BoardPinDefinition {
  pin: number;
  label: string;
  aliases?: string[];
  capabilities: PinCapability[];
  defaultRole?: string;
  caution?: string;
}

export interface BoardPinoutProfile {
  family: BoardFamily;
  boardName: string;
  architecture: string;
  voltage: "3.3V" | "5V";
  pins: BoardPinDefinition[];
}

const UNO_PROFILE: BoardPinoutProfile = {
  family: "uno",
  boardName: "Arduino Uno / AVR",
  architecture: "ATmega328P",
  voltage: "5V",
  pins: [
    { pin: 0, label: "D0 (RX)", capabilities: ["GPIO", "UART"], defaultRole: "UART0 RX", caution: "Shared with USB-Serial upload" },
    { pin: 1, label: "D1 (TX)", capabilities: ["GPIO", "UART"], defaultRole: "UART0 TX", caution: "Shared with USB-Serial upload" },
    { pin: 2, label: "D2 (INT0)", capabilities: ["GPIO"], defaultRole: "External INT0" },
    { pin: 3, label: "D3 (INT1~)", capabilities: ["GPIO", "PWM"], defaultRole: "PWM / INT1" },
    { pin: 4, label: "D4", capabilities: ["GPIO"] },
    { pin: 5, label: "D5 (~)", capabilities: ["GPIO", "PWM"] },
    { pin: 6, label: "D6 (~)", capabilities: ["GPIO", "PWM"] },
    { pin: 7, label: "D7", capabilities: ["GPIO"] },
    { pin: 8, label: "D8", capabilities: ["GPIO"] },
    { pin: 9, label: "D9 (~)", capabilities: ["GPIO", "PWM"] },
    { pin: 10, label: "D10 (SS~)", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI SS" },
    { pin: 11, label: "D11 (MOSI~)", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI MOSI" },
    { pin: 12, label: "D12 (MISO)", capabilities: ["GPIO", "SPI"], defaultRole: "SPI MISO" },
    { pin: 13, label: "D13 (SCK)", aliases: ["LED_BUILTIN"], capabilities: ["GPIO", "SPI"], defaultRole: "SPI SCK / Builtin LED" },
    { pin: 14, label: "A0 (D14)", aliases: ["A0"], capabilities: ["GPIO", "ADC"] },
    { pin: 15, label: "A1 (D15)", aliases: ["A1"], capabilities: ["GPIO", "ADC"] },
    { pin: 16, label: "A2 (D16)", aliases: ["A2"], capabilities: ["GPIO", "ADC"] },
    { pin: 17, label: "A3 (D17)", aliases: ["A3"], capabilities: ["GPIO", "ADC"] },
    { pin: 18, label: "A4 (SDA)", aliases: ["A4", "SDA"], capabilities: ["GPIO", "ADC", "I2C"], defaultRole: "I2C SDA" },
    { pin: 19, label: "A5 (SCL)", aliases: ["A5", "SCL"], capabilities: ["GPIO", "ADC", "I2C"], defaultRole: "I2C SCL" },
  ],
};

const ESP32_PROFILE: BoardPinoutProfile = {
  family: "esp32",
  boardName: "ESP32 DevKit",
  architecture: "Xtensa LX6",
  voltage: "3.3V",
  pins: [
    { pin: 0, label: "GPIO 0", capabilities: ["GPIO", "PWM", "ADC", "TOUCH", "BOOT"], defaultRole: "Boot Strap", caution: "Pulling LOW enters bootloader" },
    { pin: 1, label: "GPIO 1", capabilities: ["GPIO", "UART"], defaultRole: "UART0 TX", caution: "USB serial console TX" },
    { pin: 2, label: "GPIO 2", capabilities: ["GPIO", "PWM", "ADC", "TOUCH", "BOOT"], defaultRole: "Boot Strap / LED", caution: "Must be LOW/floating during flash" },
    { pin: 3, label: "GPIO 3", capabilities: ["GPIO", "UART"], defaultRole: "UART0 RX", caution: "USB serial console RX" },
    { pin: 4, label: "GPIO 4", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"], defaultRole: "ADC2_CH0" },
    { pin: 5, label: "GPIO 5", capabilities: ["GPIO", "PWM", "SPI", "BOOT"], defaultRole: "VSPI CS / Boot Strap" },
    { pin: 6, label: "GPIO 6", capabilities: ["FLASH"], defaultRole: "SPI Flash CLK", caution: "Internal SPI flash — do not use" },
    { pin: 7, label: "GPIO 7", capabilities: ["FLASH"], defaultRole: "SPI Flash D0", caution: "Internal SPI flash — do not use" },
    { pin: 8, label: "GPIO 8", capabilities: ["FLASH"], defaultRole: "SPI Flash D1", caution: "Internal SPI flash — do not use" },
    { pin: 9, label: "GPIO 9", capabilities: ["FLASH"], defaultRole: "SPI Flash D2", caution: "Internal SPI flash — do not use" },
    { pin: 10, label: "GPIO 10", capabilities: ["FLASH"], defaultRole: "SPI Flash D3", caution: "Internal SPI flash — do not use" },
    { pin: 11, label: "GPIO 11", capabilities: ["FLASH"], defaultRole: "SPI Flash CMD", caution: "Internal SPI flash — do not use" },
    { pin: 12, label: "GPIO 12", capabilities: ["GPIO", "PWM", "ADC", "TOUCH", "BOOT"], defaultRole: "Boot Strap", caution: "HIGH at boot sets 1.8V flash" },
    { pin: 13, label: "GPIO 13", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 14, label: "GPIO 14", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 15, label: "GPIO 15", capabilities: ["GPIO", "PWM", "ADC", "TOUCH", "BOOT"], defaultRole: "Boot Strap" },
    { pin: 16, label: "GPIO 16", capabilities: ["GPIO", "PWM", "UART"], defaultRole: "UART2 RX" },
    { pin: 17, label: "GPIO 17", capabilities: ["GPIO", "PWM", "UART"], defaultRole: "UART2 TX" },
    { pin: 18, label: "GPIO 18", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "VSPI SCK" },
    { pin: 19, label: "GPIO 19", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "VSPI MISO" },
    { pin: 21, label: "GPIO 21", aliases: ["SDA"], capabilities: ["GPIO", "PWM", "I2C"], defaultRole: "I2C SDA" },
    { pin: 22, label: "GPIO 22", aliases: ["SCL"], capabilities: ["GPIO", "PWM", "I2C"], defaultRole: "I2C SCL" },
    { pin: 23, label: "GPIO 23", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "VSPI MOSI" },
    { pin: 25, label: "GPIO 25", capabilities: ["GPIO", "PWM", "ADC", "DAC"], defaultRole: "DAC1 / ADC2" },
    { pin: 26, label: "GPIO 26", capabilities: ["GPIO", "PWM", "ADC", "DAC"], defaultRole: "DAC2 / ADC2" },
    { pin: 27, label: "GPIO 27", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 32, label: "GPIO 32", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"], defaultRole: "ADC1_CH4" },
    { pin: 33, label: "GPIO 33", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"], defaultRole: "ADC1_CH5" },
    { pin: 34, label: "GPIO 34", capabilities: ["INPUT_ONLY", "ADC"], defaultRole: "Input-Only (ADC1_CH6)", caution: "No output driver or internal pull-ups" },
    { pin: 35, label: "GPIO 35", capabilities: ["INPUT_ONLY", "ADC"], defaultRole: "Input-Only (ADC1_CH7)", caution: "No output driver or internal pull-ups" },
    { pin: 36, label: "GPIO 36 (VP)", capabilities: ["INPUT_ONLY", "ADC"], defaultRole: "Input-Only (ADC1_CH0)", caution: "No output driver or internal pull-ups" },
    { pin: 39, label: "GPIO 39 (VN)", capabilities: ["INPUT_ONLY", "ADC"], defaultRole: "Input-Only (ADC1_CH3)", caution: "No output driver or internal pull-ups" },
  ],
};

const ESP32S3_PROFILE: BoardPinoutProfile = {
  family: "esp32s3",
  boardName: "ESP32-S3",
  architecture: "Xtensa LX7",
  voltage: "3.3V",
  pins: [
    { pin: 0, label: "GPIO 0", capabilities: ["GPIO", "PWM", "BOOT"], defaultRole: "Boot Strap", caution: "Pulling LOW enters download mode" },
    { pin: 1, label: "GPIO 1", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 2, label: "GPIO 2", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 3, label: "GPIO 3", capabilities: ["GPIO", "PWM", "ADC", "TOUCH", "BOOT"], defaultRole: "JTAG Strap" },
    { pin: 4, label: "GPIO 4", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 5, label: "GPIO 5", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 6, label: "GPIO 6", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 7, label: "GPIO 7", capabilities: ["GPIO", "PWM", "ADC", "TOUCH"] },
    { pin: 8, label: "GPIO 8", aliases: ["SDA"], capabilities: ["GPIO", "PWM", "ADC", "I2C"], defaultRole: "I2C SDA" },
    { pin: 9, label: "GPIO 9", aliases: ["SCL"], capabilities: ["GPIO", "PWM", "ADC", "I2C"], defaultRole: "I2C SCL" },
    { pin: 10, label: "GPIO 10", capabilities: ["GPIO", "PWM", "ADC", "SPI"], defaultRole: "FSPI CS" },
    { pin: 11, label: "GPIO 11", capabilities: ["GPIO", "PWM", "ADC", "SPI"], defaultRole: "FSPI MOSI" },
    { pin: 12, label: "GPIO 12", capabilities: ["GPIO", "PWM", "ADC", "SPI"], defaultRole: "FSPI SCK" },
    { pin: 13, label: "GPIO 13", capabilities: ["GPIO", "PWM", "ADC", "SPI"], defaultRole: "FSPI MISO" },
    { pin: 17, label: "GPIO 17", capabilities: ["GPIO", "PWM", "ADC", "UART"], defaultRole: "UART1 TX" },
    { pin: 18, label: "GPIO 18", capabilities: ["GPIO", "PWM", "ADC", "UART"], defaultRole: "UART1 RX" },
    { pin: 19, label: "GPIO 19", capabilities: ["GPIO", "ADC"], defaultRole: "USB D-", caution: "Native USB D- if enabled" },
    { pin: 20, label: "GPIO 20", capabilities: ["GPIO", "ADC"], defaultRole: "USB D+", caution: "Native USB D+ if enabled" },
    { pin: 21, label: "GPIO 21", capabilities: ["GPIO", "PWM"] },
    { pin: 26, label: "GPIO 26", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 27, label: "GPIO 27", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 28, label: "GPIO 28", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 29, label: "GPIO 29", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 30, label: "GPIO 30", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 31, label: "GPIO 31", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 32, label: "GPIO 32", capabilities: ["FLASH"], defaultRole: "Octal SPI Flash/PSRAM", caution: "Reserved on flash/PSRAM variants" },
    { pin: 43, label: "GPIO 43", capabilities: ["GPIO", "UART"], defaultRole: "UART0 TX" },
    { pin: 44, label: "GPIO 44", capabilities: ["GPIO", "UART"], defaultRole: "UART0 RX" },
    { pin: 45, label: "GPIO 45", capabilities: ["GPIO", "BOOT"], defaultRole: "Boot Strap", caution: "VDD_SPI voltage select" },
    { pin: 46, label: "GPIO 46", capabilities: ["INPUT_ONLY", "BOOT"], defaultRole: "Boot Strap", caution: "Input-only strapping pin" },
    { pin: 48, label: "GPIO 48", capabilities: ["GPIO", "PWM"], defaultRole: "RGB LED" },
  ],
};

const ESP8266_PROFILE: BoardPinoutProfile = {
  family: "esp8266",
  boardName: "ESP8266 / NodeMCU",
  architecture: "Xtensa L106",
  voltage: "3.3V",
  pins: [
    { pin: 0, label: "GPIO 0 (D3)", capabilities: ["GPIO", "PWM", "BOOT"], defaultRole: "Boot Strap", caution: "Must be HIGH for normal boot" },
    { pin: 1, label: "GPIO 1 (TX)", capabilities: ["GPIO", "UART"], defaultRole: "UART0 TX" },
    { pin: 2, label: "GPIO 2 (D4)", capabilities: ["GPIO", "PWM", "BOOT"], defaultRole: "Boot Strap / LED" },
    { pin: 3, label: "GPIO 3 (RX)", capabilities: ["GPIO", "UART"], defaultRole: "UART0 RX" },
    { pin: 4, label: "GPIO 4 (D2)", aliases: ["SDA"], capabilities: ["GPIO", "PWM", "I2C"], defaultRole: "I2C SDA" },
    { pin: 5, label: "GPIO 5 (D1)", aliases: ["SCL"], capabilities: ["GPIO", "PWM", "I2C"], defaultRole: "I2C SCL" },
    { pin: 6, label: "GPIO 6", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 7, label: "GPIO 7", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 8, label: "GPIO 8", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 9, label: "GPIO 9", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 10, label: "GPIO 10", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 11, label: "GPIO 11", capabilities: ["FLASH"], defaultRole: "SPI Flash", caution: "Internal SPI flash — do not use" },
    { pin: 12, label: "GPIO 12 (D6)", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI MISO" },
    { pin: 13, label: "GPIO 13 (D7)", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI MOSI" },
    { pin: 14, label: "GPIO 14 (D5)", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI SCK" },
    { pin: 15, label: "GPIO 15 (D8)", capabilities: ["GPIO", "PWM", "SPI", "BOOT"], defaultRole: "SPI CS / Boot Strap", caution: "Must be LOW at boot" },
    { pin: 16, label: "GPIO 16 (D0)", capabilities: ["GPIO"], defaultRole: "Deep Sleep Wake", caution: "No PWM or I2C interrupt support" },
    { pin: 17, label: "A0 (ADC0)", aliases: ["A0"], capabilities: ["INPUT_ONLY", "ADC"], defaultRole: "ADC Input (0-1V)" },
  ],
};

const RP2040_PROFILE: BoardPinoutProfile = {
  family: "rp2040",
  boardName: "Raspberry Pi Pico (RP2040)",
  architecture: "Dual Cortex-M0+",
  voltage: "3.3V",
  pins: [
    { pin: 0, label: "GP0", capabilities: ["GPIO", "PWM", "UART", "I2C"], defaultRole: "UART0 TX / I2C0 SDA" },
    { pin: 1, label: "GP1", capabilities: ["GPIO", "PWM", "UART", "I2C"], defaultRole: "UART0 RX / I2C0 SCL" },
    { pin: 2, label: "GP2", capabilities: ["GPIO", "PWM", "SPI", "I2C"] },
    { pin: 3, label: "GP3", capabilities: ["GPIO", "PWM", "SPI", "I2C"] },
    { pin: 4, label: "GP4", aliases: ["SDA"], capabilities: ["GPIO", "PWM", "I2C", "UART"], defaultRole: "I2C0 SDA (Wire)" },
    { pin: 5, label: "GP5", aliases: ["SCL"], capabilities: ["GPIO", "PWM", "I2C", "UART"], defaultRole: "I2C0 SCL (Wire)" },
    { pin: 16, label: "GP16", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI0 RX" },
    { pin: 17, label: "GP17", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI0 CS" },
    { pin: 18, label: "GP18", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI0 SCK" },
    { pin: 19, label: "GP19", capabilities: ["GPIO", "PWM", "SPI"], defaultRole: "SPI0 TX" },
    { pin: 25, label: "GP25", aliases: ["LED_BUILTIN"], capabilities: ["GPIO", "PWM"], defaultRole: "Onboard LED" },
    { pin: 26, label: "GP26 (A0)", aliases: ["A0"], capabilities: ["GPIO", "PWM", "ADC"] },
    { pin: 27, label: "GP27 (A1)", aliases: ["A1"], capabilities: ["GPIO", "PWM", "ADC"] },
    { pin: 28, label: "GP28 (A2)", aliases: ["A2"], capabilities: ["GPIO", "PWM", "ADC"] },
  ],
};

const STM32_PROFILE: BoardPinoutProfile = {
  family: "stm32",
  boardName: "STM32 (BluePill / Nucleo)",
  architecture: "ARM Cortex-M",
  voltage: "3.3V",
  pins: [
    { pin: 0, label: "PA0", capabilities: ["GPIO", "ADC", "PWM"] },
    { pin: 1, label: "PA1", capabilities: ["GPIO", "ADC", "PWM"] },
    { pin: 2, label: "PA2", capabilities: ["GPIO", "ADC", "UART"], defaultRole: "USART2 TX" },
    { pin: 3, label: "PA3", capabilities: ["GPIO", "ADC", "UART"], defaultRole: "USART2 RX" },
    { pin: 4, label: "PA4", capabilities: ["GPIO", "ADC", "SPI"], defaultRole: "SPI1 NSS" },
    { pin: 5, label: "PA5", capabilities: ["GPIO", "ADC", "SPI"], defaultRole: "SPI1 SCK" },
    { pin: 6, label: "PA6", capabilities: ["GPIO", "ADC", "SPI"], defaultRole: "SPI1 MISO" },
    { pin: 7, label: "PA7", capabilities: ["GPIO", "ADC", "SPI"], defaultRole: "SPI1 MOSI" },
    { pin: 9, label: "PA9", capabilities: ["GPIO", "UART", "PWM"], defaultRole: "USART1 TX" },
    { pin: 10, label: "PA10", capabilities: ["GPIO", "UART", "PWM"], defaultRole: "USART1 RX" },
    { pin: 13, label: "PC13", aliases: ["LED_BUILTIN"], capabilities: ["GPIO"], defaultRole: "Onboard LED" },
  ],
};

export function getBoardPinoutForFqbn(fqbn: string): BoardPinoutProfile {
  const family = detectBoardFamily(fqbn);
  switch (family) {
    case "esp32s3":
      return ESP32S3_PROFILE;
    case "esp32":
      return ESP32_PROFILE;
    case "esp8266":
      return ESP8266_PROFILE;
    case "rp2040":
      return RP2040_PROFILE;
    case "stm32":
      return STM32_PROFILE;
    case "uno":
    case "generic":
    default:
      return UNO_PROFILE;
  }
}
