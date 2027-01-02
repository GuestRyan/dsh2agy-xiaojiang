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
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostAnchor {
    pub x: i32,
    pub y: i32,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetCursorPos, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, IsIconic,
        IsWindowVisible,
    };
    use windows::core::BOOL;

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

    struct AnchorSearch {
        best_area: i64,
        anchor: Option<HostAnchor>,
    }

    unsafe extern "system" fn enum_host_proc(hwnd: HWND, data: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 || len > 512 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len as usize) + 1];
        let n = GetWindowTextW(hwnd, &mut buf);
        if n <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        if !title.contains("Antigravity") || title.contains("Xiaojiang") {
            return BOOL(1);
        }
        let mut r = RECT::default();
        if GetWindowRect(hwnd, &mut r).is_ok() {
            let w = (r.right - r.left) as i64;
            let h = (r.bottom - r.top) as i64;
            if w >= 400 && h >= 300 {
                let area = w * h;
                let state = &mut *(data.0 as *mut AnchorSearch);
                if area > state.best_area {
                    state.best_area = area;
                    let ax = r.left + ((r.right - r.left) / 2);
                    let ay = (r.bottom - 116).max(r.top + 80);
                    state.anchor = Some(HostAnchor { x: ax, y: ay });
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
    pub fn find_host_anchor() -> Option<HostAnchor> {
        None
    }
}

pub use imp::{cursor_pos, find_host_anchor, list_monitors};
