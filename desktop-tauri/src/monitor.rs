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

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Win32::Foundation::{LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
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
}

pub use imp::{cursor_pos, list_monitors};
