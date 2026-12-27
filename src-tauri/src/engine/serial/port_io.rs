use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::fs;
#[cfg(unix)]
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SerialPortInfo {
    pub port_name: String,
    pub description: String,
    pub vendor_id: Option<String>,
    pub product_id: Option<String>,
    pub manufacturer: Option<String>,
}

#[cfg(unix)]
fn read_usb_ids_for_tty(tty_name: &str) -> (Option<String>, Option<String>, Option<String>) {
    if tty_name.is_empty() {
        return (None, None, None);
    }
    let start = Path::new("/sys/class/tty").join(tty_name).join("device");
    let Ok(mut current) = fs::canonicalize(&start) else {
        return (None, None, None);
    };
    for _ in 0..5 {
        let vid_path = current.join("idVendor");
        let pid_path = current.join("idProduct");
        if vid_path.exists() && pid_path.exists() {
            let vid = fs::read_to_string(&vid_path)
                .ok()
                .map(|s| s.trim().to_ascii_uppercase())
                .filter(|s| !s.is_empty());
            let pid = fs::read_to_string(&pid_path)
                .ok()
                .map(|s| s.trim().to_ascii_uppercase())
                .filter(|s| !s.is_empty());
            let mfg = fs::read_to_string(current.join("manufacturer"))
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            return (vid, pid, mfg);
        }
        let Some(parent) = current.parent() else {
            break;
        };
        current = parent.to_path_buf();
    }
    (None, None, None)
}

pub struct SerialDetector;

impl SerialDetector {
    #[cfg(unix)]
    pub fn list_ports() -> Vec<SerialPortInfo> {
        let mut ports = Vec::new();

        let by_id = Path::new("/dev/serial/by-id");
        if by_id.exists() {
            if let Ok(entries) = fs::read_dir(by_id) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if let Ok(target) = fs::canonicalize(&path) {
                        let desc = entry.file_name().to_string_lossy().to_string();
                        let port_name = target.to_string_lossy().to_string();
                        let tty_name = target
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_default();
                        let (vendor_id, product_id, manufacturer) = read_usb_ids_for_tty(&tty_name);
                        ports.push(SerialPortInfo {
                            port_name,
                            description: desc,
                            vendor_id,
                            product_id,
                            manufacturer,
                        });
                    }
                }
            }
        }

        let tty_class = Path::new("/sys/class/tty");
        if tty_class.exists() {
            if let Ok(entries) = fs::read_dir(tty_class) {
                for entry in entries.flatten() {
                    let file_name = entry.file_name().to_string_lossy().to_string();
                    if file_name.starts_with("ttyUSB") || file_name.starts_with("ttyACM") {
                        let dev_path = format!("/dev/{}", file_name);
                        if !Path::new(&dev_path).exists()
                            || ports.iter().any(|p| p.port_name == dev_path)
                        {
                            continue;
                        }
                        let device_path = entry.path().join("device");
                        let mut desc = "USB Serial Device".to_string();
                        let mut manufacturer = None;
                        if let Ok(uevent) = fs::read_to_string(device_path.join("uevent")) {
                            if uevent.contains("1a86") || uevent.contains("7523") {
                                desc = "ESP8266 / ESP32 (CH340 USB-UART)".to_string();
                                manufacturer = Some("WCH".to_string());
                            } else if uevent.contains("10c4") || uevent.contains("ea60") {
                                desc = "ESP32 Dev Module (Silicon Labs CP2102)".to_string();
                                manufacturer = Some("Silicon Labs".to_string());
                            } else if uevent.contains("0403") {
                                desc = "FTDI USB-UART Device".to_string();
                                manufacturer = Some("FTDI".to_string());
                            }
                        }
                        let (vendor_id, product_id, sys_manufacturer) =
                            read_usb_ids_for_tty(&file_name);
                        ports.push(SerialPortInfo {
                            port_name: dev_path,
                            description: desc,
                            vendor_id,
                            product_id,
                            manufacturer: manufacturer.or(sys_manufacturer),
                        });
                    }
                }
            }
        }

        #[cfg(target_os = "macos")]
        {
            if let Ok(entries) = fs::read_dir("/dev") {
                let dev_names: Vec<String> = entries
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .collect();
                let refs: Vec<&str> = dev_names.iter().map(String::as_str).collect();
                for name in filter_macos_cu_ports(&refs) {
                    let dev_path = format!("/dev/{}", name);
                    if !ports.iter().any(|p| p.port_name == dev_path) {
                        let lower = name.to_ascii_lowercase();
                        let (desc, manufacturer) = if lower.contains("wch") {
                            (
                                "USB Serial Device (CH340/CH341)".to_string(),
                                Some("WCH".to_string()),
                            )
                        } else if lower.contains("slab") {
                            (
                                "USB Serial Device (CP210x)".to_string(),
                                Some("Silicon Labs".to_string()),
                            )
                        } else if lower.contains("usbmodem") {
                            ("USB CDC Serial Device".to_string(), None)
                        } else {
                            ("macOS Serial Port".to_string(), None)
                        };
                        let (vendor_id, product_id, sys_manufacturer) =
                            read_usb_ids_for_tty(&file_name);
                        ports.push(SerialPortInfo {
                            port_name: dev_path,
                            description: desc,
                            vendor_id,
                            product_id,
                            manufacturer: manufacturer.or(sys_manufacturer),
                        });
                    }
                }
            }
        }

        ports.sort_by(|a, b| a.port_name.cmp(&b.port_name));
        ports
    }

    #[cfg(windows)]
    pub fn list_ports() -> Vec<SerialPortInfo> {
        super::win_serial::list_com_ports()
    }

    #[cfg(not(any(unix, windows)))]
    pub fn list_ports() -> Vec<SerialPortInfo> {
        Vec::new()
    }
}

/// Filters macOS `/dev` entries so `/dev/cu.*` call-out USB/serial devices are prioritized
/// and matching `/dev/tty.*` dial-in devices (which block on DCD) are excluded.
pub fn filter_macos_cu_ports(dev_names: &[&str]) -> Vec<String> {
    let mut cu_ports = Vec::new();
    for &name in dev_names {
        if !name.starts_with("cu.") {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.contains("bluetooth") || lower.contains("debug-console") || lower.contains("wlan")
        {
            continue;
        }
        if lower.contains("usbmodem")
            || lower.contains("usbserial")
            || lower.contains("slab_usbtouart")
            || lower.contains("wchusbserial")
            || lower.contains("ftdi")
            || lower.contains("uart")
        {
            cu_ports.push(name.to_string());
        }
    }
    cu_ports.sort();
    cu_ports
}

#[cfg(unix)]
pub fn baud_to_speed(baud: u32) -> libc::speed_t {
    match baud {
        300 => libc::B300,
        1200 => libc::B1200,
        2400 => libc::B2400,
        4800 => libc::B4800,
        9600 => libc::B9600,
        19200 => libc::B19200,
        38400 => libc::B38400,
        57600 => libc::B57600,
        115200 => libc::B115200,
        230400 => libc::B230400,
        460800 => libc::B460800,
        500000 => libc::B500000,
        576000 => libc::B576000,
        921600 => libc::B921600,
        1000000 => libc::B1000000,
        1152000 => libc::B1152000,
        1500000 => libc::B1500000,
        2000000 => libc::B2000000,
        2500000 => libc::B2500000,
        3000000 => libc::B3000000,
        3500000 => libc::B3500000,
        4000000 => libc::B4000000,
        _ => libc::B115200,
    }
}

#[cfg(unix)]
pub fn configure_termios(fd: libc::c_int, baud: u32) -> Result<(), String> {
    unsafe {
        let mut tio: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(fd, &mut tio) != 0 {
            return Err("Failed to query terminal attributes".to_string());
        }

        libc::cfmakeraw(&mut tio);
        tio.c_cflag |= libc::CREAD | libc::CLOCAL;
        tio.c_cflag &= !libc::CRTSCTS;
        tio.c_cflag &= !libc::CSIZE;
        tio.c_cflag |= libc::CS8;
        tio.c_cflag &= !libc::PARENB;
        tio.c_cflag &= !libc::CSTOPB;
        tio.c_cc[libc::VMIN] = 1;
        tio.c_cc[libc::VTIME] = 1;

        let speed = baud_to_speed(baud);
        libc::cfsetispeed(&mut tio, speed);
        libc::cfsetospeed(&mut tio, speed);

        if libc::tcsetattr(fd, libc::TCSANOW, &tio) != 0 {
            return Err("Failed to apply terminal baud rate".to_string());
        }
        libc::tcflush(fd, libc::TCIOFLUSH);

        // De-assert DTR/RTS so ESP32/ESP8266 auto-reset does not hold chip in ROM bootloader
        let mut status: libc::c_int = 0;
        if libc::ioctl(fd, libc::TIOCMGET, &mut status) == 0 {
            status &= !libc::TIOCM_DTR;
            status &= !libc::TIOCM_RTS;
            let _ = libc::ioctl(fd, libc::TIOCMSET, &status);
        }
    }
    Ok(())
}

#[cfg(unix)]
pub fn set_termios_baud_only(fd: libc::c_int, baud: u32) -> Result<(), String> {
    unsafe {
        let mut tio: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(fd, &mut tio) != 0 {
            return Err("Failed to query terminal attributes".to_string());
        }
        let speed = baud_to_speed(baud);
        libc::cfsetispeed(&mut tio, speed);
        libc::cfsetospeed(&mut tio, speed);
        if libc::tcsetattr(fd, libc::TCSANOW, &tio) != 0 {
            return Err("Failed to update baud rate in-place".to_string());
        }
    }
    Ok(())
}

/// Sets or clears a POSIX modem control bit (`TIOCM_DTR`, `TIOCM_RTS`) via `ioctl`.
///
/// # Safety
/// Caller must ensure `fd` is a valid, open TTY file descriptor owned by this process.
#[cfg(unix)]
pub unsafe fn set_unix_modem_line(
    fd: libc::c_int,
    bit: libc::c_int,
    level: bool,
) -> Result<(), String> {
    let mut status: libc::c_int = 0;
    if libc::ioctl(fd, libc::TIOCMGET, &mut status) != 0 {
        return Err(format!(
            "Failed to read serial modem lines (TIOCMGET): {}",
            std::io::Error::last_os_error()
        ));
    }
    if level {
        status |= bit;
    } else {
        status &= !bit;
    }
    if libc::ioctl(fd, libc::TIOCMSET, &status) != 0 {
        return Err(format!(
            "Failed to update serial modem lines (TIOCMSET): {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_port_filter_prioritizes_cu_over_tty_and_skips_bluetooth() {
        let devs = [
            "tty.usbmodem14201",
            "cu.usbmodem14201",
            "tty.SLAB_USBtoUART",
            "cu.SLAB_USBtoUART",
            "cu.Bluetooth-Incoming-Port",
            "cu.usbserial-0001",
        ];
        assert_eq!(
            filter_macos_cu_ports(&devs),
            vec!["cu.SLAB_USBtoUART", "cu.usbmodem14201", "cu.usbserial-0001",]
        );
    }
}
