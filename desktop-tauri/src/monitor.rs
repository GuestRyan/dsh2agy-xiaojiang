use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct MonitorRect {
    pub index: usize,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub work_left: i32,
    pub work_top: i32,
    pub work_right: i32,
    pub work_bottom: i32,
    pub scale_factor: f64,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostAnchor {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CLOAK, DWMWA_CLOAKED,
        DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetCursorPos, GetSystemMetrics, GetWindowRect, GetWindowTextLengthW,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SM_SWAPBUTTON,
    };

    unsafe extern "system" fn enum_proc(
        monitor: HMONITOR,
        _hdc: HDC,
        _clip: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let out = &mut *(data.0 as *mut Vec<MonitorRect>);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            let r = info.rcMonitor;
            let w = info.rcWork;
            let primary = (info.dwFlags & 1) != 0;
            let mut dpi_x: u32 = 96;
            let mut dpi_y: u32 = 96;
            let scale_factor =
                if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
                    && dpi_x >= 48
                {
                    (dpi_x as f64) / 96.0
                } else {
                    1.0
                };
            out.push(MonitorRect {
                index: out.len(),
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                work_left: w.left,
                work_top: w.top,
                work_right: w.right,
                work_bottom: w.bottom,
                scale_factor,
                primary,
            });
        }
        BOOL(1)
    }

    pub fn list_monitors() -> Vec<MonitorRect> {
        let mut list = Vec::<MonitorRect>::new();
        unsafe {
            let ptr = &mut list as *mut Vec<MonitorRect> as isize;
            let _ = EnumDisplayMonitors(None, None, Some(enum_proc), LPARAM(ptr));
        }
        list
    }

    pub fn cursor_pos() -> Option<(i32, i32)> {
        let mut pt = POINT::default();
        unsafe {
            if GetCursorPos(&mut pt).is_ok() {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    /// Check logical primary mouse button, respecting Windows left-handed swap (`SM_SWAPBUTTON`).
    pub fn is_left_button_down() -> bool {
        unsafe {
            let swapped = GetSystemMetrics(SM_SWAPBUTTON) != 0;
            let vk = if swapped { VK_RBUTTON } else { VK_LBUTTON };
            (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0
        }
    }

    pub fn set_window_cloaked(hwnd_raw: isize, cloaked: bool) {
        if hwnd_raw == 0 {
            return;
        }
        let val = BOOL(if cloaked { 1 } else { 0 });
        unsafe {
            let _ = DwmSetWindowAttribute(
                HWND(hwnd_raw as *mut core::ffi::c_void),
                DWMWA_CLOAK,
                (&val as *const BOOL) as *const core::ffi::c_void,
                std::mem::size_of::<BOOL>() as u32,
            );
        }
    }

    struct AnchorSearch {
        best_area: i64,
        anchor: Option<HostAnchor>,
    }

    unsafe fn process_exe_basename(hwnd: HWND) -> Option<String> {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let base = full.rsplit(['\\', '/']).next().unwrap_or(&full);
        Some(base.to_ascii_lowercase())
    }

    unsafe extern "system" fn enum_host_proc(hwnd: HWND, data: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32) as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return BOOL(1);
        }
        let exe = process_exe_basename(hwnd).unwrap_or_default();
        if exe.contains("xiaojiang") {
            return BOOL(1);
        }
        let mut title = String::new();
        let len = GetWindowTextLengthW(hwnd);
        if len > 0 && len <= 512 {
            let mut buf = vec![0u16; (len as usize) + 1];
            let n = GetWindowTextW(hwnd, &mut buf);
            if n > 0 {
                title = String::from_utf16_lossy(&buf[..n as usize]);
            }
        }
        let title_lower = title.to_ascii_lowercase();
        if title_lower.contains("xiaojiang") {
            return BOOL(1);
        }
        let is_antigravity = exe == "antigravity.exe"
            || title_lower.contains("antigravity")
            || title_lower.ends_with("antigr...");
        if !is_antigravity {
            return BOOL(1);
        }
        let mut r = RECT::default();
        let got_rect = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut r as *mut RECT) as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
            || GetWindowRect(hwnd, &mut r).is_ok();
        if got_rect {
            let w = (r.right as i64) - (r.left as i64);
            let h = (r.bottom as i64) - (r.top as i64);
            if w >= 400 && h >= 300 {
                let area = w * h;
                let state = &mut *(data.0 as *mut AnchorSearch);
                if area > state.best_area {
                    state.best_area = area;
                    let win_w = w as i32;
                    let win_h = h as i32;
                    let pad_x = ((win_w as f64) * 0.035).round() as i32;
                    let pad_x = pad_x.clamp(16, 48);
                    let zw = (win_w - pad_x * 2).max(240);
                    let zh = ((win_h as f64) * 0.38).round() as i32;
                    let zh = zh.clamp(220, (win_h / 2).max(220));
                    let zx = r.left + pad_x;
                    let zy = (r.bottom - zh - 10).max(r.top + 80);
                    state.anchor = Some(HostAnchor {
                        x: zx,
                        y: zy,
                        width: zw,
                        height: zh,
                    });
                }
            }
        }
        BOOL(1)
    }

    pub fn find_host_anchor() -> Option<HostAnchor> {
        let mut search = AnchorSearch {
            best_area: 0,
            anchor: None,
        };
        unsafe {
            let ptr = &mut search as *mut AnchorSearch as isize;
            let _ = EnumWindows(Some(enum_host_proc), LPARAM(ptr));
        }
        search.anchor
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn list_monitors() -> Vec<MonitorRect> {
        Vec::new()
    }
    pub fn cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn is_left_button_down() -> bool {
        false
    }
    pub fn set_window_cloaked(_hwnd_raw: isize, _cloaked: bool) {}
    pub fn find_host_anchor() -> Option<HostAnchor> {
        None
    }
}

pub use imp::{cursor_pos, find_host_anchor, is_left_button_down, list_monitors, set_window_cloaked};
