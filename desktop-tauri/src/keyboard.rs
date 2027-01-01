use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

/// 13 horizontal keyboard bands matching upstream windows.ps1 (counts only, no key logging).
pub const BANDS: [&[i32]; 13] = [
    &[27, 192, 9, 20, 160, 162],
    &[112, 49, 81, 65, 90, 91],
    &[113, 50, 87, 83, 88, 164],
    &[114, 51, 69, 68, 67],
    &[115, 52, 82, 70],
    &[116, 53, 84, 71, 86, 66],
    &[117, 54, 89, 72, 78, 32, 55, 85],
    &[118, 56, 73, 74, 77],
    &[119, 57, 79, 75, 188],
    &[120, 48, 80, 76, 190, 165],
    &[121, 189, 219, 186, 191, 92, 93],
    &[122, 123, 187, 221, 220, 222, 8, 13, 161, 163],
    &[
        33, 34, 35, 36, 37, 38, 39, 40, 44, 45, 46, 144, 145, 19, 96, 97, 98, 99, 100, 101, 102,
        103, 104, 105, 106, 107, 109, 110, 111,
    ],
];

#[cfg(windows)]
fn held(vk: i32) -> bool {
    unsafe { windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(vk) < 0 }
}

#[cfg(not(windows))]
fn held(_vk: i32) -> bool {
    false
}

/// Filter shortcut chords and never synthesize a press on modifier release.
pub fn sample_bands(counts: &mut [u8; 13], prev_held: &mut [u8; 13], filter: bool) -> bool {
    let shortcut = filter && (held(17) || held(18) || held(91) || held(92));
    let mut dirty = false;
    for i in 0..13 {
        let mut n = 0u8;
        for &vk in BANDS[i] {
            if filter && (vk == 20 || (91..=93).contains(&vk) || (160..=165).contains(&vk)) {
                continue;
            }
            if held(vk) {
                n = n.saturating_add(1);
            }
        }
        let delta = n.saturating_sub(prev_held[i]);
        let next = n.min(counts[i].saturating_add(if shortcut { 0 } else { delta }));
        prev_held[i] = n;
        if counts[i] != next {
            counts[i] = next;
            dirty = true;
        }
    }
    dirty
}

pub fn spawn_keyboard(
    enabled: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    filter: bool,
    mut on_change: impl FnMut([u8; 13]) + Send + 'static,
) -> JoinHandle<()> {
    thread::Builder::new()
        .name("xj-keys".into())
        .spawn(move || {
            let mut counts = [0u8; 13];
            let mut prev_held = [0u8; 13];
            let mut was_enabled = false;
            while !stop.load(Ordering::Relaxed) {
                if !enabled.load(Ordering::Relaxed) {
                    if was_enabled {
                        was_enabled = false;
                        if counts != [0u8; 13] {
                            counts = [0u8; 13];
                            prev_held = [0u8; 13];
                            on_change(counts);
                        }
                    }
                    thread::sleep(Duration::from_millis(80));
                    continue;
                }
                was_enabled = true;
                if sample_bands(&mut counts, &mut prev_held, filter) {
                    on_change(counts);
                }
                thread::sleep(Duration::from_millis(8));
            }
        })
        .expect("failed to spawn xj-keys thread")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_thirteen_bands_matching_upstream() {
        assert_eq!(BANDS.len(), 13);
        assert!(BANDS[6].contains(&32)); // Space bar
        assert!(BANDS[11].contains(&13)); // Enter
    }
}
