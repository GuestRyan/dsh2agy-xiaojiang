pub mod http_push;
pub mod keyboard;
pub mod monitor;
pub mod spectrum;
pub mod wasapi;

use http_push::LoopbackEndpoint;
use monitor::MonitorRect;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, State};

#[derive(Debug, Clone)]
struct CliConfig {
    mode: String,
    endpoint: String,
    token: String,
    parent_pid: Option<u32>,
}

fn parse_cli() -> CliConfig {
    let args: Vec<String> = std::env::args().collect();
    let mut mode = "desktop".to_string();
    let mut endpoint = std::env::var("XIAOJIANG_ENDPOINT").unwrap_or_default();
    let token = std::env::var("XIAOJIANG_TOKEN").unwrap_or_default();
    let mut parent_pid: Option<u32> = std::env::var("XIAOJIANG_PARENT_PID")
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok());

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" => {
                if let Some(v) = args.get(i + 1) {
                    mode = v.trim().to_ascii_lowercase();
                    i += 1;
                }
            }
            "--endpoint" => {
                if let Some(v) = args.get(i + 1) {
                    endpoint = v.trim().to_string();
                    i += 1;
                }
            }
            "--parent-pid" => {
                if let Some(v) = args.get(i + 1) {
                    parent_pid = v.trim().parse::<u32>().ok();
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    CliConfig {
        mode,
        endpoint,
        token,
        parent_pid,
    }
}

#[cfg(windows)]
fn wait_parent_exit(pid: u32, stop: Arc<AtomicBool>, on_exit: impl FnOnce() + Send + 'static) {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    thread::Builder::new()
        .name("xj-parent-watch".into())
        .spawn(move || unsafe {
            let handle = match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                Ok(h) => h,
                Err(_) => {
                    stop.store(true, Ordering::Relaxed);
                    on_exit();
                    return;
                }
            };
            while !stop.load(Ordering::Relaxed) {
                let res = WaitForSingleObject(handle, 500);
                if res == WAIT_OBJECT_0 {
                    stop.store(true, Ordering::Relaxed);
                    let _ = CloseHandle(handle);
                    on_exit();
                    return;
                }
            }
            let _ = CloseHandle(handle);
        })
        .expect("failed to spawn xj-parent-watch");
}

#[cfg(not(windows))]
fn wait_parent_exit(_pid: u32, _stop: Arc<AtomicBool>, _on_exit: impl FnOnce() + Send + 'static) {}

fn run_audio_only(cfg: CliConfig) {
    let endpoint = match LoopbackEndpoint::parse(&cfg.endpoint) {
        Ok(ep) => ep,
        Err(err) => {
            eprintln!("[xiaojiang-desktop] invalid endpoint: {err}");
            std::process::exit(2);
        }
    };
    if cfg.token.is_empty() {
        eprintln!("[xiaojiang-desktop] missing XIAOJIANG_TOKEN");
        std::process::exit(2);
    }

    let enabled = Arc::new(AtomicBool::new(true));
    let stop = Arc::new(AtomicBool::new(false));

    if let Some(pid) = cfg.parent_pid {
        wait_parent_exit(pid, Arc::clone(&stop), || {});
    }

    let ep = endpoint.clone();
    let token = cfg.token.clone();
    let stop_cap = Arc::clone(&stop);
    let handle = wasapi::spawn_capture(enabled, Arc::clone(&stop), move |frame| {
        if stop_cap.load(Ordering::Relaxed) {
            return;
        }
        if let Ok(body) = serde_json::to_string(&frame) {
            let _ = ep.post_json("/xiaojiang/rhythm-frame", &token, &body);
        }
    });

    while !stop.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(120));
    }
    let _ = handle.join();
}

struct DesktopState {
    endpoint: String,
    token: String,
    rhythm_enabled: Arc<AtomicBool>,
    hands_enabled: Arc<AtomicBool>,
    dragging: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

#[derive(Serialize)]
struct BootstrapInfo {
    endpoint: String,
    token: String,
}

#[derive(Serialize, Clone)]
struct CursorPayload {
    x: f64,
    y: f64,
    inside: bool,
}

#[derive(Serialize, Clone)]
struct CrossMonitorPayload {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale_factor: f64,
}

#[tauri::command]
fn get_bootstrap(state: State<'_, DesktopState>) -> BootstrapInfo {
    BootstrapInfo {
        endpoint: state.endpoint.clone(),
        token: state.token.clone(),
    }
}

#[tauri::command]
fn set_interactive(window: tauri::WebviewWindow, interactive: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(!interactive)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_rhythm_capture(state: State<'_, DesktopState>, enabled: bool) {
    state.rhythm_enabled.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn set_typing_hands(state: State<'_, DesktopState>, enabled: bool) {
    state.hands_enabled.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn set_dragging(state: State<'_, DesktopState>, dragging: bool) {
    state.dragging.store(dragging, Ordering::Relaxed);
}

#[tauri::command]
fn get_monitors() -> Vec<MonitorRect> {
    monitor::list_monitors()
}

fn apply_monitor_workarea(window: &tauri::WebviewWindow, m: &MonitorRect) -> Result<(), String> {
    let w = (m.work_right - m.work_left).max(160) as u32;
    let h = (m.work_bottom - m.work_top).max(160) as u32;
    window
        .set_position(PhysicalPosition::new(m.work_left, m.work_top))
        .map_err(|e| e.to_string())?;
    window
        .set_size(PhysicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    // Cross-DPI move triggers WM_DPICHANGED which may rescale the first size; re-assert exact physical rect.
    if let (Ok(pos), Ok(sz)) = (window.outer_position(), window.outer_size()) {
        if pos.x != m.work_left || pos.y != m.work_top || sz.width != w || sz.height != h {
            let _ = window.set_position(PhysicalPosition::new(m.work_left, m.work_top));
            let _ = window.set_size(PhysicalSize::new(w, h));
        }
    }
    Ok(())
}

#[tauri::command]
fn restore_monitor_for_point(window: tauri::WebviewWindow, x: i32, y: i32) -> Result<bool, String> {
    let monitors = monitor::list_monitors();
    let target = monitors
        .iter()
        .find(|m| x >= m.left && x < m.right && y >= m.top && y < m.bottom)
        .or_else(|| monitors.iter().find(|m| m.primary))
        .or_else(|| monitors.first());
    let Some(m) = target else {
        return Ok(false);
    };
    apply_monitor_workarea(&window, m)?;
    Ok(true)
}

#[tauri::command]
fn move_to_monitor(window: tauri::WebviewWindow, index: usize) -> Result<bool, String> {
    let list = monitor::list_monitors();
    let target = list.iter().find(|m| m.index == index).or_else(|| list.first());
    let Some(m) = target else {
        return Ok(false);
    };
    apply_monitor_workarea(&window, m)?;
    Ok(true)
}

#[tauri::command]
fn place_bottom_right(window: tauri::WebviewWindow) -> Result<bool, String> {
    let monitors = monitor::list_monitors();
    let primary = monitors
        .iter()
        .find(|m| m.primary)
        .or_else(|| monitors.first());
    let Some(m) = primary else {
        return Ok(false);
    };
    apply_monitor_workarea(&window, m)?;
    Ok(true)
}

#[derive(Serialize)]
struct LogicalAnchor {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
fn get_host_anchor(window: tauri::WebviewWindow) -> Option<LogicalAnchor> {
    let raw = monitor::find_host_anchor()?;
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let monitors = monitor::list_monitors();
    let cx = pos.x + (size.width as i32) / 2;
    let cy = pos.y + (size.height as i32) / 2;
    let mon_scale = monitors
        .iter()
        .find(|m| cx >= m.left && cx < m.right && cy >= m.top && cy < m.bottom)
        .map(|m| m.scale_factor)
        .unwrap_or_else(|| window.scale_factor().ok().unwrap_or(1.0));
    let safe_scale = if mon_scale > 0.1 { mon_scale } else { 1.0 };
    let win_right = pos.x + size.width as i32;
    let win_bottom = pos.y + size.height as i32;
    let ix1 = raw.x.max(pos.x);
    let iy1 = raw.y.max(pos.y);
    let ix2 = (raw.x + raw.width).min(win_right);
    let iy2 = (raw.y + raw.height).min(win_bottom);
    if ix2 - ix1 < 40 || iy2 - iy1 < 40 {
        return None;
    }
    Some(LogicalAnchor {
        x: ((ix1 - pos.x) as f64) / safe_scale,
        y: ((iy1 - pos.y) as f64) / safe_scale,
        width: ((ix2 - ix1) as f64) / safe_scale,
        height: ((iy2 - iy1) as f64) / safe_scale,
    })
}

#[cfg(windows)]
fn set_win_cloaked(window: &tauri::WebviewWindow, cloaked: bool) {
    if let Ok(hwnd) = window.hwnd() {
        monitor::set_window_cloaked(hwnd.0 as isize, cloaked);
    }
}

#[cfg(not(windows))]
fn set_win_cloaked(_window: &tauri::WebviewWindow, _cloaked: bool) {}

#[tauri::command]
fn uncloak_window(window: tauri::WebviewWindow) {
    set_win_cloaked(&window, false);
}

#[tauri::command]
fn request_exit(app: tauri::AppHandle, state: State<'_, DesktopState>) {
    state.stop.store(true, Ordering::Relaxed);
    app.exit(0);
}

fn run_desktop(cfg: CliConfig) {
    let endpoint_base = if cfg.endpoint.is_empty() {
        String::new()
    } else {
        match LoopbackEndpoint::parse(&cfg.endpoint) {
            Ok(ep) => ep.base_url(),
            Err(err) => {
                eprintln!("[xiaojiang-desktop] invalid endpoint: {err}");
                std::process::exit(2);
            }
        }
    };

    let rhythm_enabled = Arc::new(AtomicBool::new(false));
    let hands_enabled = Arc::new(AtomicBool::new(false));
    let dragging = Arc::new(AtomicBool::new(false));
    let stop = Arc::new(AtomicBool::new(false));

    let state = DesktopState {
        endpoint: endpoint_base,
        token: cfg.token,
        rhythm_enabled: Arc::clone(&rhythm_enabled),
        hands_enabled: Arc::clone(&hands_enabled),
        dragging: Arc::clone(&dragging),
        stop: Arc::clone(&stop),
    };

    let stop_setup = Arc::clone(&stop);
    let rhythm_setup = Arc::clone(&rhythm_enabled);
    let hands_setup = Arc::clone(&hands_enabled);
    let dragging_setup = Arc::clone(&dragging);
    let parent_pid = cfg.parent_pid;

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            set_interactive,
            set_rhythm_capture,
            set_typing_hands,
            set_dragging,
            get_monitors,
            move_to_monitor,
            place_bottom_right,
            restore_monitor_for_point,
            get_host_anchor,
            uncloak_window,
            request_exit,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();

            if let Some(win) = app.get_webview_window("main") {
                let monitors = monitor::list_monitors();
                let primary = monitors
                    .iter()
                    .find(|m| m.primary)
                    .or_else(|| monitors.first());
                if let Some(m) = primary {
                    let _ = apply_monitor_workarea(&win, m);
                }
                let _ = win.set_always_on_top(true);
                let _ = win.set_ignore_cursor_events(true);
                let _ = win.show();
            }

            if let Some(pid) = parent_pid {
                let h_exit = handle.clone();
                wait_parent_exit(pid, Arc::clone(&stop_setup), move || {
                    h_exit.exit(0);
                });
            }

            // 60 Hz cursor hit-test emitter (works even while WS_EX_TRANSPARENT / ignore cursor is active).
            let h_cursor = handle.clone();
            let stop_cursor = Arc::clone(&stop_setup);
            let drag_cursor = Arc::clone(&dragging_setup);
            thread::Builder::new()
                .name("xj-cursor".into())
                .spawn(move || {
                    let mut last_x = i32::MIN;
                    let mut last_y = i32::MIN;
                    let mut last_inside = false;
                    while !stop_cursor.load(Ordering::Relaxed) {
                        if let (Some((cx, cy)), Some(win)) =
                            (monitor::cursor_pos(), h_cursor.get_webview_window("main"))
                        {
                            if let (Ok(pos), Ok(size), Ok(scale)) =
                                (win.outer_position(), win.outer_size(), win.scale_factor())
                            {
                                let dx = cx - pos.x;
                                let dy = cy - pos.y;
                                let inside = dx >= 0
                                    && dy >= 0
                                    && dx < size.width as i32
                                    && dy < size.height as i32;
                                let mut is_drag = drag_cursor.load(Ordering::Relaxed);
                                if is_drag && !monitor::is_left_button_down() {
                                    drag_cursor.store(false, Ordering::Relaxed);
                                    is_drag = false;
                                    let _ = h_cursor.emit("xj-drag-force-end", true);
                                }
                                if is_drag && !inside {
                                    let monitors = monitor::list_monitors();
                                    if let Some(target_m) = monitors.iter().find(|m| {
                                        cx >= m.left && cx < m.right && cy >= m.top && cy < m.bottom
                                    }) {
                                        // Cloak via DWMWA_CLOAK before cross-monitor move so the old DOM position
                                        // never flashes for 1 frame on the new monitor before JS rebases coordinates.
                                        set_win_cloaked(&win, true);
                                        if apply_monitor_workarea(&win, target_m).is_ok() {
                                            let safe_new_scale = if target_m.scale_factor > 0.1 {
                                                target_m.scale_factor
                                            } else {
                                                1.0
                                            };
                                            let nx = ((cx - target_m.work_left) as f64) / safe_new_scale;
                                            let ny = ((cy - target_m.work_top) as f64) / safe_new_scale;
                                            let work_w = ((target_m.work_right - target_m.work_left).max(160) as f64) / safe_new_scale;
                                            let work_h = ((target_m.work_bottom - target_m.work_top).max(160) as f64) / safe_new_scale;
                                            let _ = h_cursor.emit(
                                                "xj-monitor-crossed",
                                                CrossMonitorPayload {
                                                    x: nx,
                                                    y: ny,
                                                    width: work_w,
                                                    height: work_h,
                                                    scale_factor: safe_new_scale,
                                                },
                                            );
                                            let h_uncloak = h_cursor.clone();
                                            thread::spawn(move || {
                                                thread::sleep(Duration::from_millis(120));
                                                if let Some(w) = h_uncloak.get_webview_window("main") {
                                                    set_win_cloaked(&w, false);
                                                }
                                            });
                                            last_x = cx;
                                            last_y = cy;
                                            last_inside = true;
                                            thread::sleep(Duration::from_millis(16));
                                            continue;
                                        }
                                        set_win_cloaked(&win, false);
                                        thread::sleep(Duration::from_millis(16));
                                        continue;
                                    }
                                }
                                if is_drag || inside || last_inside {
                                    if cx != last_x || cy != last_y || inside != last_inside {
                                        last_x = cx;
                                        last_y = cy;
                                        last_inside = inside;
                                        let safe_scale = if scale > 0.1 { scale } else { 1.0 };
                                        let _ = h_cursor.emit(
                                            "xj-cursor",
                                            CursorPayload {
                                                x: (dx as f64) / safe_scale,
                                                y: (dy as f64) / safe_scale,
                                                inside,
                                            },
                                        );
                                    }
                                }
                            }
                        }
                        thread::sleep(Duration::from_millis(16));
                    }
                })
                .expect("failed to spawn xj-cursor");

            // 8 ms global keyboard 13-band sampler for typing hands.
            let h_keys = handle.clone();
            let stop_keys = Arc::clone(&stop_setup);
            keyboard::spawn_keyboard(hands_setup, stop_keys, true, move |bands| {
                let _ = h_keys.emit("xj-desktop-hands", bands.to_vec());
            });

            // Native WASAPI loopback capture feeding rhythm engine via IPC.
            let h_audio = handle.clone();
            let stop_audio = Arc::clone(&stop_setup);
            wasapi::spawn_capture(rhythm_setup, stop_audio, move |frame| {
                let _ = h_audio.emit("xj-rhythm-frame", frame);
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error running xiaojiang-desktop");
}

pub fn run() {
    let cfg = parse_cli();
    if cfg.mode == "audio-only" {
        run_audio_only(cfg);
    } else {
        run_desktop(cfg);
    }
}
