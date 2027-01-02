pub mod http_push;
pub mod keyboard;
pub mod monitor;
pub mod spectrum;
pub mod wasapi;

use http_push::LoopbackEndpoint;
use monitor::MonitorRect;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WindowEvent};

const MIN_WORKAREA_DIM: i64 = 160;
const MAX_WORKAREA_DIM: i64 = 16_384;
const UNCLOAK_FALLBACK_MS: u64 = 120;

#[derive(Debug, Clone, PartialEq, Eq)]
struct CliConfig {
    mode: String,
    endpoint: String,
    token: String,
    parent_pid: Option<u32>,
}

fn parse_cli_from<I, S>(args: I, env_endpoint: String, env_token: String, env_parent: Option<u32>) -> CliConfig
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let list: Vec<String> = args.into_iter().map(Into::into).collect();
    let mut mode = "desktop".to_string();
    let mut endpoint = env_endpoint;
    let mut parent_pid = env_parent;

    let mut i = 1;
    while i < list.len() {
        match list[i].as_str() {
            "--mode" => {
                if let Some(v) = list.get(i + 1) {
                    mode = v.trim().to_ascii_lowercase();
                    i += 1;
                }
            }
            "--endpoint" => {
                if let Some(v) = list.get(i + 1) {
                    endpoint = v.trim().to_string();
                    i += 1;
                }
            }
            "--parent-pid" => {
                if let Some(v) = list.get(i + 1) {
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
        token: env_token,
        parent_pid,
    }
}

fn parse_cli() -> CliConfig {
    let env_endpoint = std::env::var("XIAOJIANG_ENDPOINT").unwrap_or_default();
    let env_token = std::env::var("XIAOJIANG_TOKEN").unwrap_or_default();
    let env_parent = std::env::var("XIAOJIANG_PARENT_PID")
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok());
    parse_cli_from(std::env::args(), env_endpoint, env_token, env_parent)
}

/// Safe monitor workarea calculation using i64 arithmetic to prevent overflow/underflow
/// on tiny, virtualized, inverted, or negative-coordinate secondary monitors.
pub fn compute_workarea_rect(m: &MonitorRect) -> (i32, i32, u32, u32) {
    let w = (m.work_right as i64 - m.work_left as i64).clamp(MIN_WORKAREA_DIM, MAX_WORKAREA_DIM) as u32;
    let h = (m.work_bottom as i64 - m.work_top as i64).clamp(MIN_WORKAREA_DIM, MAX_WORKAREA_DIM) as u32;
    (m.work_left, m.work_top, w, h)
}

/// Resolve the real effective scale factor for a screen coordinate using GetDpiForMonitor data.
pub fn scale_factor_for_point(monitors: &[MonitorRect], x: i32, y: i32, fallback: f64) -> f64 {
    let raw = monitors
        .iter()
        .find(|m| x >= m.left && x < m.right && y >= m.top && y < m.bottom)
        .map(|m| m.scale_factor)
        .unwrap_or(fallback);
    if raw.is_finite() && raw > 0.1 {
        raw
    } else {
        1.0
    }
}

/// Resolve the effective scale factor for the monitor containing a window rectangle's center.
pub fn scale_factor_for_rect(
    monitors: &[MonitorRect],
    pos_x: i32,
    pos_y: i32,
    width: u32,
    height: u32,
    fallback: f64,
) -> f64 {
    let cx = (pos_x as i64).saturating_add((width as i64) / 2) as i32;
    let cy = (pos_y as i64).saturating_add((height as i64) / 2) as i32;
    scale_factor_for_point(monitors, cx, cy, fallback)
}

/// Compute exponential backoff delay for retry loops.
pub fn backoff_ms(fail_count: u32, base_ms: u64, max_ms: u64) -> u64 {
    if fail_count == 0 {
        return 0;
    }
    let shift = fail_count.saturating_sub(1).min(16);
    base_ms.saturating_mul(1u64 << shift).min(max_ms)
}

#[derive(Default)]
struct PushBackoffState {
    fail_count: u32,
    auth_fail_count: u32,
    next_allowed: Option<Instant>,
}

impl PushBackoffState {
    fn can_send(&self, now: Instant) -> bool {
        self.next_allowed.map(|t| now >= t).unwrap_or(true)
    }

    fn record_ok(&mut self) {
        self.fail_count = 0;
        self.auth_fail_count = 0;
        self.next_allowed = None;
    }

    /// Returns `(delay_ms, should_stop_auth)`
    fn record_failure(&mut self, now: Instant, status: Option<u16>) -> (u64, bool) {
        self.fail_count = self.fail_count.saturating_add(1);
        if matches!(status, Some(401 | 403)) {
            self.auth_fail_count = self.auth_fail_count.saturating_add(1);
            let delay = backoff_ms(self.auth_fail_count, 2_000, 10_000);
            self.next_allowed = Some(now + Duration::from_millis(delay));
            return (delay, self.auth_fail_count >= 3);
        }
        let delay = backoff_ms(self.fail_count, 250, 5_000);
        self.next_allowed = Some(now + Duration::from_millis(delay));
        (delay, false)
    }
}

/// Gate an uncloak operation against a monotonic generation counter so stale fallback threads
/// or delayed rAF callbacks never uncloak a newer cross-monitor move prematurely.
pub fn should_uncloak(current_gen: u64, target_gen: Option<u64>) -> bool {
    match target_gen {
        Some(g) => current_gen == g,
        None => true,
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
    let mut backoff = PushBackoffState::default();
    let handle = wasapi::spawn_capture(enabled, Arc::clone(&stop), move |frame| {
        if stop_cap.load(Ordering::Relaxed) {
            return;
        }
        let now = Instant::now();
        if !backoff.can_send(now) {
            return;
        }
        if let Ok(body) = serde_json::to_string(&frame) {
            match ep.post_json("/xiaojiang/rhythm-frame", &token, &body) {
                Ok(status) if (200..300).contains(&status) => {
                    backoff.record_ok();
                }
                Ok(status) => {
                    let (delay_ms, stop_auth) = backoff.record_failure(now, Some(status));
                    if backoff.fail_count == 1 || backoff.fail_count % 10 == 0 || stop_auth {
                        eprintln!(
                            "[xiaojiang-desktop] rhythm-frame HTTP {status}, backing off {delay_ms}ms (fail #{})",
                            backoff.fail_count
                        );
                    }
                    if stop_auth {
                        eprintln!("[xiaojiang-desktop] repeated auth failure; stopping audio-only worker");
                        stop_cap.store(true, Ordering::Relaxed);
                    }
                }
                Err(_) => {
                    let (delay_ms, _) = backoff.record_failure(now, None);
                    if backoff.fail_count == 1 || backoff.fail_count % 10 == 0 {
                        eprintln!(
                            "[xiaojiang-desktop] rhythm-frame push failed, backing off {delay_ms}ms (fail #{})",
                            backoff.fail_count
                        );
                    }
                }
            }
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
    cloak_gen: Arc<AtomicU64>,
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
    cloak_gen: u64,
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
fn set_window_focus(window: tauri::WebviewWindow, focus: bool) -> Result<(), String> {
    if focus {
        let _ = window.set_ignore_cursor_events(false);
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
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
    let (x, y, w, h) = compute_workarea_rect(m);
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(PhysicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    // Cross-DPI moves trigger WM_DPICHANGED which may rescale the first size; re-assert exact physical rect.
    for _ in 0..2 {
        if let (Ok(pos), Ok(sz)) = (window.outer_position(), window.outer_size()) {
            if pos.x == x && pos.y == y && sz.width == w && sz.height == h {
                break;
            }
            let _ = window.set_position(PhysicalPosition::new(x, y));
            let _ = window.set_size(PhysicalSize::new(w, h));
        } else {
            break;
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
    let fallback_scale = window.scale_factor().ok().unwrap_or(1.0);
    let mon_scale = scale_factor_for_rect(&monitors, pos.x, pos.y, size.width, size.height, fallback_scale);
    let safe_scale = mon_scale;
    let win_right = (pos.x as i64).saturating_add(size.width as i64);
    let win_bottom = (pos.y as i64).saturating_add(size.height as i64);
    let ix1 = (raw.x as i64).max(pos.x as i64);
    let iy1 = (raw.y as i64).max(pos.y as i64);
    let ix2 = (raw.x as i64 + raw.width as i64).min(win_right);
    let iy2 = (raw.y as i64 + raw.height as i64).min(win_bottom);
    if ix2 - ix1 < 40 || iy2 - iy1 < 40 {
        return None;
    }
    Some(LogicalAnchor {
        x: ((ix1 - pos.x as i64) as f64) / safe_scale,
        y: ((iy1 - pos.y as i64) as f64) / safe_scale,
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
fn uncloak_window(
    window: tauri::WebviewWindow,
    state: State<'_, DesktopState>,
    cloak_gen: Option<u64>,
) {
    let cur = state.cloak_gen.load(Ordering::SeqCst);
    if should_uncloak(cur, cloak_gen) {
        set_win_cloaked(&window, false);
    }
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
    let cloak_gen = Arc::new(AtomicU64::new(0));

    let state = DesktopState {
        endpoint: endpoint_base,
        token: cfg.token,
        rhythm_enabled: Arc::clone(&rhythm_enabled),
        hands_enabled: Arc::clone(&hands_enabled),
        dragging: Arc::clone(&dragging),
        stop: Arc::clone(&stop),
        cloak_gen: Arc::clone(&cloak_gen),
    };

    let stop_setup = Arc::clone(&stop);
    let stop_exit = Arc::clone(&stop);
    let stop_win = Arc::clone(&stop);
    let rhythm_setup = Arc::clone(&rhythm_enabled);
    let hands_setup = Arc::clone(&hands_enabled);
    let dragging_setup = Arc::clone(&dragging);
    let cloak_setup = Arc::clone(&cloak_gen);
    let parent_pid = cfg.parent_pid;

    let app = tauri::Builder::default()
        .manage(state)
        .on_window_event(move |_win, event| {
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
                stop_win.store(true, Ordering::Relaxed);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            set_interactive,
            set_window_focus,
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
                let stop_parent = Arc::clone(&stop_setup);
                wait_parent_exit(pid, Arc::clone(&stop_setup), move || {
                    stop_parent.store(true, Ordering::Relaxed);
                    h_exit.exit(0);
                });
            }

            // 60 Hz cursor hit-test emitter (works even while WS_EX_TRANSPARENT / ignore cursor is active).
            let h_cursor = handle.clone();
            let stop_cursor = Arc::clone(&stop_setup);
            let drag_cursor = Arc::clone(&dragging_setup);
            let cloak_cursor = Arc::clone(&cloak_setup);
            thread::Builder::new()
                .name("xj-cursor".into())
                .spawn(move || {
                    let mut last_x = i32::MIN;
                    let mut last_y = i32::MIN;
                    let mut last_inside = false;
                    let mut cached_monitors = monitor::list_monitors();
                    let mut last_mon_refresh = Instant::now();

                    while !stop_cursor.load(Ordering::Relaxed) {
                        if let (Some((cx, cy)), Some(win)) =
                            (monitor::cursor_pos(), h_cursor.get_webview_window("main"))
                        {
                            if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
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
                                if last_mon_refresh.elapsed() >= Duration::from_millis(500)
                                    || (is_drag && !inside)
                                {
                                    cached_monitors = monitor::list_monitors();
                                    last_mon_refresh = Instant::now();
                                }
                                if is_drag && !inside {
                                    if let Some(target_m) = cached_monitors.iter().find(|m| {
                                        cx >= m.left && cx < m.right && cy >= m.top && cy < m.bottom
                                    }) {
                                        // Bump monotonic generation before cloaking so stale uncloak threads/rAF
                                        // from an earlier cross-monitor hop cannot reveal this move prematurely.
                                        let gen = cloak_cursor.fetch_add(1, Ordering::SeqCst) + 1;
                                        set_win_cloaked(&win, true);
                                        if apply_monitor_workarea(&win, target_m).is_ok() {
                                            let safe_new_scale = if target_m.scale_factor.is_finite()
                                                && target_m.scale_factor > 0.1
                                            {
                                                target_m.scale_factor
                                            } else {
                                                1.0
                                            };
                                            let (_, _, work_w_px, work_h_px) =
                                                compute_workarea_rect(target_m);
                                            let nx = ((cx - target_m.work_left) as f64)
                                                / safe_new_scale;
                                            let ny = ((cy - target_m.work_top) as f64)
                                                / safe_new_scale;
                                            let work_w = (work_w_px as f64) / safe_new_scale;
                                            let work_h = (work_h_px as f64) / safe_new_scale;
                                            let _ = h_cursor.emit(
                                                "xj-monitor-crossed",
                                                CrossMonitorPayload {
                                                    x: nx,
                                                    y: ny,
                                                    width: work_w,
                                                    height: work_h,
                                                    scale_factor: safe_new_scale,
                                                    cloak_gen: gen,
                                                },
                                            );
                                            let h_uncloak = h_cursor.clone();
                                            let cloak_check = Arc::clone(&cloak_cursor);
                                            thread::spawn(move || {
                                                thread::sleep(Duration::from_millis(
                                                    UNCLOAK_FALLBACK_MS,
                                                ));
                                                if should_uncloak(
                                                    cloak_check.load(Ordering::SeqCst),
                                                    Some(gen),
                                                ) {
                                                    if let Some(w) =
                                                        h_uncloak.get_webview_window("main")
                                                    {
                                                        set_win_cloaked(&w, false);
                                                    }
                                                }
                                            });
                                            last_x = cx;
                                            last_y = cy;
                                            last_inside = true;
                                            thread::sleep(Duration::from_millis(16));
                                            continue;
                                        }
                                        if should_uncloak(
                                            cloak_cursor.load(Ordering::SeqCst),
                                            Some(gen),
                                        ) {
                                            set_win_cloaked(&win, false);
                                        }
                                        thread::sleep(Duration::from_millis(16));
                                        continue;
                                    }
                                }
                                if is_drag || inside || last_inside {
                                    if cx != last_x || cy != last_y || inside != last_inside {
                                        last_x = cx;
                                        last_y = cy;
                                        last_inside = inside;
                                        let fallback_scale = win.scale_factor().ok().unwrap_or(1.0);
                                        let safe_scale = scale_factor_for_rect(
                                            &cached_monitors,
                                            pos.x,
                                            pos.y,
                                            size.width,
                                            size.height,
                                            fallback_scale,
                                        );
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
        .build(tauri::generate_context!())
        .expect("error building xiaojiang-desktop");

    app.run(move |_app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            stop_exit.store(true, Ordering::Relaxed);
        }
    });
}

pub fn run() {
    let cfg = parse_cli();
    if cfg.mode == "audio-only" {
        run_audio_only(cfg);
    } else {
        run_desktop(cfg);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_monitors() -> Vec<MonitorRect> {
        vec![
            MonitorRect {
                index: 0,
                left: 0,
                top: 0,
                right: 2560,
                bottom: 1440,
                work_left: 0,
                work_top: 0,
                work_right: 2560,
                work_bottom: 1392,
                scale_factor: 1.0,
                primary: true,
            },
            MonitorRect {
                index: 1,
                left: -2560,
                top: 0,
                right: 0,
                bottom: 1600,
                work_left: -2560,
                work_top: 0,
                work_right: 0,
                work_bottom: 1528,
                scale_factor: 1.5,
                primary: false,
            },
        ]
    }

    #[test]
    fn parses_cli_flags_with_env_fallback() {
        let cfg = parse_cli_from(
            ["exe", "--mode", "AUDIO-ONLY", "--endpoint", "http://127.0.0.1:9999", "--parent-pid", "42"],
            "http://127.0.0.1:1".into(),
            "secret".into(),
            Some(7),
        );
        assert_eq!(cfg.mode, "audio-only");
        assert_eq!(cfg.endpoint, "http://127.0.0.1:9999");
        assert_eq!(cfg.token, "secret");
        assert_eq!(cfg.parent_pid, Some(42));
    }

    #[test]
    fn compute_workarea_handles_tiny_inverted_and_negative_monitors() {
        let neg = MonitorRect {
            index: 1,
            left: -2560,
            top: -100,
            right: 0,
            bottom: 1500,
            work_left: -2560,
            work_top: -100,
            work_right: 0,
            work_bottom: 1428,
            scale_factor: 1.5,
            primary: false,
        };
        assert_eq!(compute_workarea_rect(&neg), (-2560, -100, 2560, 1528));

        let tiny = MonitorRect {
            index: 2,
            left: 0,
            top: 0,
            right: 80,
            bottom: 60,
            work_left: 0,
            work_top: 0,
            work_right: 80,
            work_bottom: 60,
            scale_factor: 1.0,
            primary: false,
        };
        assert_eq!(compute_workarea_rect(&tiny), (0, 0, 160, 160));

        let inverted = MonitorRect {
            index: 3,
            left: 100,
            top: 100,
            right: 50,
            bottom: 20,
            work_left: 100,
            work_top: 100,
            work_right: 50,
            work_bottom: 20,
            scale_factor: 1.0,
            primary: false,
        };
        assert_eq!(compute_workarea_rect(&inverted), (100, 100, 160, 160));
    }

    #[test]
    fn scale_factor_unifies_mixed_dpi_and_negative_coords() {
        let mons = sample_monitors();
        assert_eq!(scale_factor_for_rect(&mons, 0, 0, 2560, 1392, 9.0), 1.0);
        assert_eq!(scale_factor_for_rect(&mons, -2560, 0, 2560, 1528, 1.0), 1.5);
        // Outside all monitors falls back safely; invalid fallback clamps to 1.0
        assert_eq!(scale_factor_for_point(&mons, 9000, 9000, 1.25), 1.25);
        assert_eq!(scale_factor_for_point(&mons, 9000, 9000, 0.0), 1.0);
        assert_eq!(scale_factor_for_point(&mons, 9000, 9000, f64::NAN), 1.0);
    }

    #[test]
    fn cloak_generation_blocks_stale_uncloak() {
        assert!(should_uncloak(2, Some(2)));
        assert!(!should_uncloak(3, Some(2)));
        assert!(should_uncloak(3, None));
    }

    #[test]
    fn audio_only_push_backoff_scales_and_stops_on_repeated_401() {
        let t0 = Instant::now();
        let mut state = PushBackoffState::default();
        assert!(state.can_send(t0));

        let (d1, s1) = state.record_failure(t0, None);
        assert_eq!(d1, 250);
        assert!(!s1);
        assert!(!state.can_send(t0 + Duration::from_millis(100)));
        assert!(state.can_send(t0 + Duration::from_millis(300)));

        let (d2, _) = state.record_failure(t0, Some(500));
        assert_eq!(d2, 500);
        state.record_ok();
        assert_eq!(state.fail_count, 0);
        assert!(state.can_send(t0));

        let (_, a1) = state.record_failure(t0, Some(401));
        let (_, a2) = state.record_failure(t0, Some(401));
        let (_, a3) = state.record_failure(t0, Some(403));
        assert!(!a1 && !a2 && a3);
    }
}
