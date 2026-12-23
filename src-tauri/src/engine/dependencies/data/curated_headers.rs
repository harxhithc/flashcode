use std::path::Path;

pub(crate) fn lookup_curated_header(header_lower: &str) -> Option<(&'static str, &'static str)> {
    let base = Path::new(header_lower)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(header_lower);

    let hit = match base {
        "wifimanager.h" => (
            "WiFiManager",
            "ESP8266 & ESP32 WiFi connection manager with captive portal",
        ),
        "arduinojson.h" | "arduinojson.hpp" => (
            "ArduinoJson",
            "Efficient C++ JSON library for embedded IoT systems",
        ),
        "pubsubclient.h" => ("PubSubClient", "MQTT client library for embedded messaging"),
        "dht.h" | "dht_u.h" => (
            "DHT sensor library",
            "Adafruit driver for DHT11, DHT22, and AM2302 sensors",
        ),
        "adafruit_sensor.h" => (
            "Adafruit Unified Sensor",
            "Common sensor abstraction layer required by Adafruit sensor drivers",
        ),
        "fastled.h" => (
            "FastLED",
            "High performance LED animation library for addressable strips",
        ),
        "asynctcp.h" => ("AsyncTCP", "Asynchronous TCP library for ESP32"),
        "espasynctcp.h" => ("ESPAsyncTCP", "Asynchronous TCP library for ESP8266"),
        "espasyncwebserver.h" => (
            "ESPAsyncWebServer",
            "Asynchronous HTTP and WebSocket server for ESP32 & ESP8266",
        ),
        "asyncmqttclient.h" => (
            "AsyncMqttClient",
            "Asynchronous MQTT client for ESP32 & ESP8266",
        ),
        "websocketsclient.h" | "websocketsserver.h" | "websockets.h" => (
            "WebSockets",
            "WebSocket server and client library for Arduino/ESP",
        ),
        "liquidcrystal_i2c.h" => (
            "LiquidCrystal I2C",
            "I2C LCD display driver for 16x2 and 20x4 screens",
        ),
        "esp32servo.h" => (
            "ESP32Servo",
            "PWM servo motor driver designed for ESP32 timers",
        ),
        "mfrc522.h" => ("MFRC522", "RFID MFRC522 SPI reader library"),
        "hx711.h" => (
            "HX711 Arduino Library",
            "24-bit ADC load cell amplifier driver for HX711",
        ),
        "onewire.h" => ("OneWire", "Dallas/Maxim 1-Wire protocol library"),
        "dallastemperature.h" => ("DallasTemperature", "DS18B20 temperature sensor driver"),
        "adafruit_neopixel.h" => ("Adafruit NeoPixel", "NeoPixel WS2812/SK6812 RGB LED driver"),
        "adafruit_ssd1306.h" => (
            "Adafruit SSD1306",
            "OLED 128x64/128x32 I2C/SPI display driver",
        ),
        "adafruit_gfx.h" => (
            "Adafruit GFX Library",
            "Core graphics library for Adafruit displays",
        ),
        "adafruit_sh110x.h" => ("Adafruit SH110X", "SH1106/SH1107 OLED display driver"),
        "adafruit_st7735.h" | "adafruit_st7789.h" | "adafruit_st77xx.h" => (
            "Adafruit ST7735 and ST7789 Library",
            "TFT LCD display driver for ST7735/ST7789",
        ),
        "adafruit_ili9341.h" => ("Adafruit ILI9341", "TFT LCD display driver for ILI9341"),
        "adafruit_bme280.h" => (
            "Adafruit BME280 Library",
            "BME280 humidity, pressure, and temperature sensor driver",
        ),
        "adafruit_bmp280.h" => (
            "Adafruit BMP280 Library",
            "BMP280 barometric pressure and temperature sensor driver",
        ),
        "adafruit_mpu6050.h" => (
            "Adafruit MPU6050",
            "MPU6050 6-axis accelerometer and gyroscope driver",
        ),
        "adafruit_ina219.h" => (
            "Adafruit INA219",
            "INA219 high-side DC current/voltage/power sensor driver",
        ),
        "adafruit_vl53l0x.h" => (
            "Adafruit_VL53L0X",
            "VL53L0X Time-of-Flight laser ranging sensor driver",
        ),
        "adafruit_busio_register.h" | "adafruit_i2cdevice.h" | "adafruit_spidevice.h" => (
            "Adafruit BusIO",
            "I2C/SPI/Register abstraction library for Adafruit drivers",
        ),
        "adafruit_pwmservodriver.h" => (
            "Adafruit PWM Servo Driver Library",
            "PCA9685 16-channel 12-bit PWM/Servo driver",
        ),
        "adafruit_bno055.h" => (
            "Adafruit BNO055",
            "BNO055 9-DOF absolute orientation sensor driver",
        ),
        "adafruit_bno08x.h" => ("Adafruit BNO08x", "BNO08x 9-DOF IMU sensor driver"),
        "adafruit_ads1x15.h" => (
            "Adafruit ADS1X15",
            "ADS1015/ADS1115 12/16-bit I2C ADC driver",
        ),
        "adafruit_mcp23x17.h" | "adafruit_mcp23017.h" => (
            "Adafruit MCP23017 Arduino Library",
            "MCP23017 16-bit I2C GPIO expander driver",
        ),
        "adafruit_sht31.h" => (
            "Adafruit SHT31 Library",
            "SHT31 temperature and humidity sensor driver",
        ),
        "adafruit_ahtx0.h" => (
            "Adafruit AHTX0",
            "AHT10/AHT20 temperature and humidity sensor driver",
        ),
        "adafruit_sgp30.h" => ("Adafruit SGP30 Sensor", "SGP30 air quality sensor driver"),
        "ssd1306wire.h" | "sh1106wire.h" | "oleddisplay.h" | "oleddisplayui.h" => (
            "ESP8266 and ESP32 OLED driver for SSD1306 displays",
            "ThingPulse SSD1306/SH1106 I2C & SPI OLED display driver",
        ),
        "u8g2lib.h" | "u8x8lib.h" => ("U8g2", "Monochrome display graphics library"),
        "tft_espi.h" => (
            "TFT_eSPI",
            "High-speed TFT/ePaper graphics library for ESP32/ESP8266/RP2040",
        ),
        "lovyangfx.hpp" | "lovyangfx.h" => (
            "LovyanGFX",
            "High-speed graphics library for ESP32/RP2040 displays",
        ),
        "lvgl.h" => (
            "lvgl",
            "Light and Versatile Graphics Library for embedded UIs",
        ),
        "gxepd2_bw.h" | "gxepd2_3c.h" | "gxepd2_7c.h" | "gxepd2_gfx.h" => {
            ("GxEPD2", "SPI e-paper display driver for Arduino & ESP32")
        }
        "rtclib.h" => ("RTClib", "Real-time clock driver for DS1307/DS3231"),
        "ntpclient.h" => ("NTPClient", "Network Time Protocol client"),
        "tinygps++.h" | "tinygpsplus.h" => ("TinyGPSPlus", "NMEA GPS sentence parser"),
        "tinygps.h" => ("TinyGPS", "Compact NMEA GPS parser"),
        "radiolib.h" => (
            "RadioLib",
            "Universal wireless communication library for LoRa/FSK/Sub-GHz",
        ),
        "lora.h" => ("LoRa", "SX1276/77/78/79 LoRa transceiver library"),
        "sx126x-arduino.h" => (
            "SX126x-Arduino",
            "LoRa SX126x transceiver library for ESP32/nRF52",
        ),
        "lmic.h" => ("MCCI LoRaWAN LMIC library", "LoRaWAN MAC in C library"),
        "heltec.h" => (
            "Heltec ESP32 Dev-Boards",
            "Heltec ESP32 LoRa & OLED board support library",
        ),
        "nimbledevice.h"
        | "nimbleserver.h"
        | "nimbleclient.h"
        | "nimbleadvertising.h"
        | "nimbleutils.h" => (
            "NimBLE-Arduino",
            "Lightweight Bluetooth Low Energy stack for ESP32",
        ),
        "accelstepper.h" => ("AccelStepper", "Stepper motor acceleration control"),
        "irremote.hpp" | "irremote.h" => ("IRremote", "Infrared remote send and receive library"),
        "onebutton.h" => (
            "OneButton",
            "Button debounce, single/double-click, and long-press library",
        ),
        "bounce2.h" => ("Bounce2", "Button debouncing library for Arduino"),
        "ezbutton.h" => (
            "ezButton",
            "Easy-to-use button debounce and press counter library",
        ),
        "rotaryencoder.h" => ("RotaryEncoder", "Quadrature rotary encoder decoder library"),
        "encoder.h" => ("Encoder", "High-performance quadrature encoder library"),
        "newping.h" => ("NewPing", "HC-SR04 / ultrasonic distance sensor library"),
        "blynksimpleesp32.h" | "blynksimpleesp8266.h" | "blynksimplestream.h" => {
            ("Blynk", "Blynk IoT platform client library")
        }
        "firebase_esp_client.h" => (
            "Firebase Arduino Client Library for ESP8266 and ESP32",
            "Firebase RTDB/Firestore/Auth client for ESP8266 & ESP32",
        ),
        "esp_mail_client.h" => (
            "ESP Mail Client",
            "SMTP/IMAP email client for ESP32 & ESP8266",
        ),
        "timelib.h" => ("Time", "Timekeeping functionality for Arduino"),
        "timezone.h" => ("Timezone", "Automatic DST and timezone conversion library"),
        "tinygsmclient.h" => (
            "TinyGSM",
            "AT-command GSM/LTE cellular modem client library",
        ),
        "pid_v1.h" => ("PID", "Proportional-Integral-Derivative controller library"),
        "rf24.h" | "nrf24l01.h" => ("RF24", "nRF24L01(+) 2.4GHz wireless transceiver driver"),
        "mcp_can.h" => ("mcp_can", "MCP2515 CAN-BUS controller library"),
        "md_max72xx.h" => ("MD_MAX72XX", "MAX7219/MAX7221 LED matrix driver"),
        "md_parola.h" => ("MD_Parola", "Scrolling LED matrix text effects library"),
        "tm1637display.h" => ("TM1637", "4-digit 7-segment TM1637 LED display driver"),
        "neoswserial.h" => (
            "NeoSWSerial",
            "Efficient interrupt-driven software serial library",
        ),
        "m5stack.h" => ("M5Stack", "M5Stack Core all-in-one ESP32 library"),
        "m5unified.h" => ("M5Unified", "Unified hardware library for M5Stack devices"),
        "crc32.h" => ("CRC32", "Fast CRC32 checksum calculation library"),
        "qmc5883lcompass.h" => (
            "QMC5883LCompass",
            "QMC5883L 3-axis magnetometer compass driver",
        ),
        "vl53l0x.h" => (
            "VL53L0X",
            "Pololu VL53L0X Time-of-Flight ranging sensor driver",
        ),
        "mpu6050.h" => ("MPU6050", "MPU6050 6-axis motion tracking sensor library"),
        "max30105.h" => (
            "SparkFun MAX3010x Pulse and Proximity Sensor Library",
            "MAX30102/MAX30105 optical pulse oximeter and heart-rate sensor driver",
        ),
        "sparkfun_bno08x_arduino_library.h" => (
            "SparkFun BNO08x Cortex Based IMU",
            "SparkFun BNO080/BNO085/BNO086 9-DOF IMU driver",
        ),
        "thingspeak.h" => ("ThingSpeak", "ThingSpeak IoT analytics platform client"),
        "sinricpro.h" => (
            "SinricPro",
            "Alexa & Google Home smart device integration library",
        ),
        "sdfat.h" => ("SdFat", "High-speed FAT16/FAT32/exFAT SD card library"),
        "modbusmaster.h" => ("ModbusMaster", "RS485/RTU Modbus master protocol library"),
        "msgpack.h" => ("MsgPack", "MessagePack binary serialization library"),
        "esp32time.h" => ("ESP32Time", "Internal RTC helper library for ESP32"),
        "arduinohttpclient.h" => (
            "ArduinoHttpClient",
            "HTTP/WebSocket client library for Arduino",
        ),
        "arduinobearssl.h" => ("ArduinoBearSSL", "BearSSL TLS/crypto library for Arduino"),
        "uipethernet.h" => ("UIPEthernet", "ENC28J60 Ethernet controller library"),
        "ledcontrol.h" => (
            "LedControl",
            "MAX7219/MAX7221 7-segment & matrix LED driver",
        ),
        "dfrobotdfplayermini.h" => (
            "DFRobotDFPlayerMini",
            "DFPlayer Mini MP3 module serial driver",
        ),
        "sensirioni2cscd4x.h" => ("Sensirion I2C SCD4x", "SCD40/SCD41 CO2 sensor driver"),
        "pcf8574.h" => ("PCF8574", "PCF8574 8-bit I2C I/O expander library"),
        _ => return None,
    };
    Some(hit)
}
