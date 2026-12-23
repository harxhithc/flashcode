use super::port_io::SerialPortInfo;
use super::reader_common::{check_takeover_request, flush_batches};
use super::{
    emit_disconnect, emit_serial, ActiveSerialSession, SerialMonitorManager, StreamingUtf8Decoder,
};
use std::collections::HashMap;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::Mutex;
use windows_sys::core::GUID;
use windows_sys::Win32::Devices::Communication::{
    EscapeCommFunction, GetCommState, PurgeComm, SetCommState, SetCommTimeouts, CLRDTR, CLRRTS,
    COMMTIMEOUTS, DCB, NOPARITY, ONESTOPBIT, PURGE_RXCLEAR, PURGE_TXCLEAR, SETDTR, SETRTS,
};
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    SetupDiGetDeviceRegistryPropertyW, SetupDiOpenDevRegKey, DICS_FLAG_GLOBAL, DIGCF_PRESENT,
    DIREG_DEV, SPDRP_FRIENDLYNAME, SPDRP_HARDWAREID, SPDRP_MFG, SP_DEVINFO_DATA,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_BAD_COMMAND, ERROR_GEN_FAILURE,
    ERROR_INVALID_HANDLE, ERROR_OPERATION_ABORTED, GENERIC_READ, GENERIC_WRITE, HANDLE,
    INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FlushFileBuffers, ReadFile, WriteFile, OPEN_EXISTING,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegEnumValueW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE,
    KEY_READ, REG_SZ,
};

const GUID_DEVCLASS_PORTS: GUID = GUID {
    data1: 0x4d36_e978,
    data2: 0xe325,
    data3: 0x11ce,
    data4: [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
};

use crate::engine::platform::to_wide_null;

fn from_wide_slice(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end]).trim().to_string()
}

fn normalize_com_device_path(port: &str) -> String {
    let trimmed = port.trim();
    if trimmed.starts_with(r"\\.\") {
        trimmed.to_string()
    } else {
        format!(r"\\.\{}", trimmed)
    }
}

fn parse_vid_pid(hardware_id: &str) -> (Option<String>, Option<String>) {
    let upper = hardware_id.to_ascii_uppercase();
    let vid = upper.find("VID_").and_then(|idx| {
        let hex = upper.get(idx + 4..idx + 8)?;
        if hex.chars().all(|c| c.is_ascii_hexdigit()) {
            Some(hex.to_ascii_lowercase())
        } else {
            None
        }
    });
    let pid = upper.find("PID_").and_then(|idx| {
        let hex = upper.get(idx + 4..idx + 8)?;
        if hex.chars().all(|c| c.is_ascii_hexdigit()) {
            Some(hex.to_ascii_lowercase())
        } else {
            None
        }
    });
    (vid, pid)
}

unsafe fn query_dev_registry_string(
    dev_info: windows_sys::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO,
    dev_data: &SP_DEVINFO_DATA,
    prop: u32,
) -> Option<String> {
    let mut buf = [0u16; 512];
    let mut reg_type = 0u32;
    let mut req_bytes = 0u32;
    let ok = SetupDiGetDeviceRegistryPropertyW(
        dev_info,
        dev_data,
        prop,
        &mut reg_type,
        buf.as_mut_ptr() as *mut u8,
        (buf.len() * 2) as u32,
        &mut req_bytes,
    );
    if ok != 0 {
        let s = from_wide_slice(&buf);
        if !s.is_empty() {
            return Some(s);
        }
    }
    None
}

unsafe fn query_port_name(
    dev_info: windows_sys::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO,
    dev_data: &SP_DEVINFO_DATA,
) -> Option<String> {
    let hkey = SetupDiOpenDevRegKey(dev_info, dev_data, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_READ);
    if hkey.is_null() || ptr::eq(hkey, INVALID_HANDLE_VALUE) {
        return None;
    }
    let val_name = to_wide_null("PortName");
    let mut reg_type = 0u32;
    let mut buf = [0u16; 64];
    let mut byte_len = (buf.len() * 2) as u32;
    let status = RegQueryValueExW(
        hkey,
        val_name.as_ptr(),
        ptr::null(),
        &mut reg_type,
        buf.as_mut_ptr() as *mut u8,
        &mut byte_len,
    );
    RegCloseKey(hkey);
    if status == 0 && reg_type == REG_SZ {
        let name = from_wide_slice(&buf);
        if name.to_ascii_uppercase().starts_with("COM") {
            return Some(name);
        }
    }
    None
}

fn append_registry_serialcomm_ports(ports: &mut Vec<SerialPortInfo>) {
    unsafe {
        let subkey = to_wide_null(r"HARDWARE\DEVICEMAP\SERIALCOMM");
        let mut hkey: HKEY = ptr::null_mut();
        if RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return;
        }
        let mut index = 0u32;
        loop {
            let mut val_name = [0u16; 256];
            let mut val_name_len = val_name.len() as u32;
            let mut data = [0u16; 128];
            let mut data_bytes = (data.len() * 2) as u32;
            let mut reg_type = 0u32;
            let res = RegEnumValueW(
                hkey,
                index,
                val_name.as_mut_ptr(),
                &mut val_name_len,
                ptr::null(),
                &mut reg_type,
                data.as_mut_ptr() as *mut u8,
                &mut data_bytes,
            );
            if res != 0 {
                break;
            }
            index += 1;
            if reg_type == REG_SZ {
                let port_name = from_wide_slice(&data);
                if port_name.to_ascii_uppercase().starts_with("COM")
                    && !ports
                        .iter()
                        .any(|p| p.port_name.eq_ignore_ascii_case(&port_name))
                {
                    ports.push(SerialPortInfo {
                        port_name: port_name.clone(),
                        description: format!("Serial Device ({})", port_name),
                        vendor_id: None,
                        product_id: None,
                        manufacturer: None,
                    });
                }
            }
        }
        RegCloseKey(hkey);
    }
}

pub(crate) fn com_port_sort_key(port: &str) -> (u32, String) {
    let trimmed = port.trim();
    let upper = trimmed.to_ascii_uppercase();
    let num = upper
        .strip_prefix("COM")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(u32::MAX);
    (num, upper)
}

/// Enumerates Windows COM ports natively via SetupAPI + Registry fallback (no PowerShell spawn).
pub fn list_com_ports() -> Vec<SerialPortInfo> {
    let mut ports = Vec::new();
    unsafe {
        let dev_info = SetupDiGetClassDevsW(
            &GUID_DEVCLASS_PORTS,
            ptr::null(),
            ptr::null_mut(),
            DIGCF_PRESENT,
        );
        if dev_info != 0 && dev_info != INVALID_HANDLE_VALUE as isize {
            let mut index = 0u32;
            loop {
                let mut dev_data: SP_DEVINFO_DATA = std::mem::zeroed();
                dev_data.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
                if SetupDiEnumDeviceInfo(dev_info, index, &mut dev_data) == 0 {
                    break;
                }
                index += 1;

                let Some(port_name) = query_port_name(dev_info, &dev_data) else {
                    continue;
                };
                if ports
                    .iter()
                    .any(|p: &SerialPortInfo| p.port_name.eq_ignore_ascii_case(&port_name))
                {
                    continue;
                }

                let friendly = query_dev_registry_string(dev_info, &dev_data, SPDRP_FRIENDLYNAME)
                    .unwrap_or_else(|| format!("Serial Device ({})", port_name));
                let manufacturer = query_dev_registry_string(dev_info, &dev_data, SPDRP_MFG);
                let hw_id = query_dev_registry_string(dev_info, &dev_data, SPDRP_HARDWAREID)
                    .unwrap_or_default();
                let (vendor_id, product_id) = parse_vid_pid(&hw_id);

                ports.push(SerialPortInfo {
                    port_name,
                    description: friendly,
                    vendor_id,
                    product_id,
                    manufacturer,
                });
            }
            SetupDiDestroyDeviceInfoList(dev_info);
        }
    }

    append_registry_serialcomm_ports(&mut ports);
    ports.sort_by_key(|a| com_port_sort_key(&a.port_name));
    ports
}

fn configure_dcb(handle: HANDLE, baud_rate: u32) -> Result<(), String> {
    unsafe {
        let mut dcb: DCB = std::mem::zeroed();
        dcb.DCBlength = std::mem::size_of::<DCB>() as u32;
        if GetCommState(handle, &mut dcb) == 0 {
            return Err(format!(
                "GetCommState failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        dcb.BaudRate = baud_rate;
        dcb.ByteSize = 8;
        dcb.Parity = NOPARITY;
        dcb.StopBits = ONESTOPBIT;

        // Enable binary mode, set DTR high, RTS disabled, and clear hardware/software flow control
        let clear_mask: u32 = (1 << 1)
            | (1 << 2)
            | (1 << 3)
            | (0b11 << 4)
            | (1 << 6)
            | (1 << 8)
            | (1 << 9)
            | (1 << 10)
            | (1 << 11)
            | (0b11 << 12)
            | (1 << 14);
        dcb._bitfield = (dcb._bitfield & !clear_mask) | 1 | (1 << 4);

        if SetCommState(handle, &dcb) == 0 {
            return Err(format!(
                "SetCommState failed: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

pub fn open_com_port(port: &str, baud_rate: u32) -> Result<isize, String> {
    let dev_path = normalize_com_device_path(port);
    let wide = to_wide_null(&dev_path);
    unsafe {
        let handle = CreateFileW(
            wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            0,
            ptr::null(),
            OPEN_EXISTING,
            0,
            ptr::null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(format!(
                "Failed to open {}: {}",
                port,
                std::io::Error::last_os_error()
            ));
        }

        if let Err(err) = configure_dcb(handle, baud_rate) {
            CloseHandle(handle);
            return Err(err);
        }

        let timeouts = COMMTIMEOUTS {
            ReadIntervalTimeout: u32::MAX,
            ReadTotalTimeoutMultiplier: 0,
            ReadTotalTimeoutConstant: 15,
            WriteTotalTimeoutMultiplier: 0,
            WriteTotalTimeoutConstant: 2000,
        };
        if SetCommTimeouts(handle, &timeouts) == 0 {
            let err = std::io::Error::last_os_error();
            CloseHandle(handle);
            return Err(format!("SetCommTimeouts failed: {}", err));
        }

        let _ = PurgeComm(handle, PURGE_RXCLEAR | PURGE_TXCLEAR);
        Ok(handle as isize)
    }
}

pub fn set_com_baud_only(handle_raw: isize, baud_rate: u32) -> Result<(), String> {
    let handle = handle_raw as HANDLE;
    unsafe {
        let mut dcb: DCB = std::mem::zeroed();
        dcb.DCBlength = std::mem::size_of::<DCB>() as u32;
        if GetCommState(handle, &mut dcb) == 0 {
            return Err("GetCommState failed during baud switch".to_string());
        }
        dcb.BaudRate = baud_rate;
        if SetCommState(handle, &dcb) == 0 {
            return Err("SetCommState failed during baud switch".to_string());
        }
    }
    Ok(())
}

pub fn write_com_port(handle_raw: isize, data: &[u8]) -> Result<(), String> {
    let handle = handle_raw as HANDLE;
    let mut written_total = 0usize;
    unsafe {
        while written_total < data.len() {
            let mut written_chunk = 0u32;
            let remaining = &data[written_total..];
            let chunk_len = remaining.len().min(u32::MAX as usize) as u32;
            let ok = WriteFile(
                handle,
                remaining.as_ptr(),
                chunk_len,
                &mut written_chunk,
                ptr::null_mut(),
            );
            if ok == 0 {
                return Err(format!(
                    "Failed to write serial data: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if written_chunk == 0 {
                return Err("Serial write timed out (0 bytes written).".to_string());
            }
            written_total += written_chunk as usize;
        }
        let _ = FlushFileBuffers(handle);
    }
    Ok(())
}

pub fn set_win_dtr(handle_raw: isize, level: bool) -> Result<(), String> {
    let handle = handle_raw as HANDLE;
    let func = if level { SETDTR } else { CLRDTR };
    unsafe {
        if EscapeCommFunction(handle, func) == 0 {
            return Err(format!(
                "Failed to set DTR: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

pub fn set_win_rts(handle_raw: isize, level: bool) -> Result<(), String> {
    let handle = handle_raw as HANDLE;
    let func = if level { SETRTS } else { CLRRTS };
    unsafe {
        if EscapeCommFunction(handle, func) == 0 {
            return Err(format!(
                "Failed to set RTS: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

pub async fn reset_win_handle(handle_raw: isize) -> Result<(), String> {
    set_win_rts(handle_raw, true)?;
    set_win_dtr(handle_raw, true)?;
    tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
    set_win_dtr(handle_raw, false)?;
    tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;
    set_win_rts(handle_raw, false)?;
    Ok(())
}

pub fn close_com_handle(handle_raw: isize) {
    let handle = handle_raw as HANDLE;
    if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
        unsafe {
            CloseHandle(handle);
        }
    }
}

pub(super) struct WinReaderConfig {
    pub raw_handle: isize,
    pub port_name: String,
    pub win_label: Option<String>,
    pub app: AppHandle,
    pub sessions: Arc<Mutex<HashMap<String, Arc<Mutex<ActiveSerialSession>>>>>,
    pub shutdown_flag: Arc<AtomicBool>,
    pub closed_flag: Arc<AtomicBool>,
    pub rt_handle: tokio::runtime::Handle,
}

fn is_fatal_win_read_error(err: u32) -> bool {
    matches!(
        err,
        ERROR_ACCESS_DENIED
            | ERROR_INVALID_HANDLE
            | ERROR_BAD_COMMAND
            | ERROR_GEN_FAILURE
            | ERROR_OPERATION_ABORTED
    )
}

pub(super) fn spawn_win_reader(cfg: WinReaderConfig) -> std::thread::JoinHandle<()> {
    let WinReaderConfig {
        raw_handle,
        port_name,
        win_label,
        app: app_clone,
        sessions: sessions_ref,
        shutdown_flag: flag_reader,
        closed_flag: closed_reader,
        rt_handle,
    } = cfg;

    std::thread::spawn(move || {
        let handle = raw_handle as HANDLE;
        let mut buf = [0u8; 8192];
        let mut decoder = StreamingUtf8Decoder::new();
        let mut raw_batch: Vec<u8> = Vec::with_capacity(4096);
        let mut last_emit = std::time::Instant::now();
        let mut last_takeover_check = std::time::Instant::now();
        let batch_window = std::time::Duration::from_millis(12);

        while !flag_reader.load(Ordering::Relaxed) {
            if last_takeover_check.elapsed() > std::time::Duration::from_millis(200) {
                last_takeover_check = std::time::Instant::now();
                if check_takeover_request(&port_name, &app_clone, win_label.as_deref()) {
                    break;
                }
            }

            let mut bytes_read = 0u32;
            let ok = unsafe {
                ReadFile(
                    handle,
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                    &mut bytes_read,
                    ptr::null_mut(),
                )
            };

            if ok == 0 {
                let err = unsafe { GetLastError() };
                if is_fatal_win_read_error(err) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            } else if bytes_read > 0 {
                let slice = &buf[..bytes_read as usize];
                raw_batch.extend_from_slice(slice);
                decoder.push_bytes(slice);
            }

            if (decoder.has_pending() || !raw_batch.is_empty())
                && (decoder.pending_len() >= 4096
                    || raw_batch.len() >= 4096
                    || last_emit.elapsed() >= batch_window)
            {
                flush_batches(
                    &mut raw_batch,
                    &mut decoder,
                    &app_clone,
                    win_label.as_deref(),
                    false,
                );
                last_emit = std::time::Instant::now();
            }
        }

        flush_batches(
            &mut raw_batch,
            &mut decoder,
            &app_clone,
            win_label.as_deref(),
            true,
        );

        if !closed_reader.swap(true, Ordering::SeqCst) {
            close_com_handle(raw_handle);
        }

        let is_active_shutdown = flag_reader.load(Ordering::Relaxed);
        rt_handle.spawn(async move {
            let mut sessions = sessions_ref.lock().await;
            if let Some(s_arc) = sessions.remove(&port_name) {
                let mut s = s_arc.lock().await;
                SerialMonitorManager::stop_session_internal(&mut s).await;
            }
            if !is_active_shutdown {
                emit_serial(
                    &app_clone,
                    win_label.as_deref(),
                    "serial-output",
                    &format!("\n[Serial Monitor] Port {} disconnected.\n", port_name),
                );
                emit_disconnect(&app_clone, win_label.as_deref(), &port_name);
            }
        });
    })
}
