use crate::spectrum::{BandAnalyzer, SpectrumFrame};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Win32::Foundation::E_FAIL;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_E_DEVICE_INVALIDATED,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    const WAVE_FORMAT_PCM: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    // Little-endian GUID bytes for KSDATAFORMAT_SUBTYPE_PCM and KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
    const SUBTYPE_PCM: [u8; 16] = [
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
    ];
    const SUBTYPE_FLOAT: [u8; 16] = [
        0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
    ];

    #[derive(Clone, Copy, Debug)]
    enum SampleFormat {
        F32,
        I16,
    }

    #[derive(Clone, Copy, Debug)]
    struct AudioFormat {
        rate: u32,
        channels: usize,
        sample_format: SampleFormat,
    }

    unsafe fn parse_format(pwfx: *const WAVEFORMATEX) -> Option<AudioFormat> {
        if pwfx.is_null() {
            return None;
        }
        let wfx = &*pwfx;
        let channels = wfx.nChannels as usize;
        if channels == 0 {
            return None;
        }
        let rate = wfx.nSamplesPerSec;
        let bits = wfx.wBitsPerSample;
        let tag = wfx.wFormatTag;

        let sample_format = if tag == WAVE_FORMAT_IEEE_FLOAT && bits == 32 {
            SampleFormat::F32
        } else if tag == WAVE_FORMAT_PCM && bits == 16 {
            SampleFormat::I16
        } else if tag == WAVE_FORMAT_EXTENSIBLE && wfx.cbSize >= 22 {
            let raw = pwfx as *const u8;
            let mut sub = [0u8; 16];
            std::ptr::copy_nonoverlapping(raw.add(24), sub.as_mut_ptr(), 16);
            if sub == SUBTYPE_FLOAT && bits == 32 {
                SampleFormat::F32
            } else if sub == SUBTYPE_PCM && bits == 16 {
                SampleFormat::I16
            } else {
                return None;
            }
        } else {
            return None;
        };

        Some(AudioFormat {
            rate,
            channels,
            sample_format,
        })
    }

    unsafe fn capture_once(
        enabled: &Arc<AtomicBool>,
        stop: &Arc<AtomicBool>,
        origin: Instant,
        on_frame: &mut impl FnMut(SpectrumFrame),
    ) -> Result<(), windows::core::Error> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let audio_client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let pwfx = audio_client.GetMixFormat()?;
        let fmt_opt = parse_format(pwfx);
        let fmt = match fmt_opt {
            Some(f) => f,
            None => {
                CoTaskMemFree(Some(pwfx as *const _));
                return Err(windows::core::Error::from(E_FAIL));
            }
        };

        // 50 ms shared-mode loopback buffer in 100 ns units
        let init_res = audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            500_000,
            0,
            pwfx,
            None,
        );
        CoTaskMemFree(Some(pwfx as *const _));
        init_res?;

        let capture_client: IAudioCaptureClient = audio_client.GetService()?;
        audio_client.Start()?;

        let mut analyzer = BandAnalyzer::new(fmt.rate);
        let mut left = Vec::<f32>::with_capacity(2048);
        let mut right = Vec::<f32>::with_capacity(2048);
        let mut result = Ok(());

        while !stop.load(Ordering::Relaxed) && enabled.load(Ordering::Relaxed) {
            let mut packet_len = match capture_client.GetNextPacketSize() {
                Ok(n) => n,
                Err(e) => {
                    result = Err(e);
                    break;
                }
            };

            if packet_len == 0 {
                // Push silent zero blocks periodically when nothing renders so PLL decays cleanly.
                thread::sleep(Duration::from_millis(10));
                continue;
            }

            while packet_len > 0 && !stop.load(Ordering::Relaxed) && enabled.load(Ordering::Relaxed) {
                let mut data_ptr = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                match capture_client.GetBuffer(&mut data_ptr, &mut frames, &mut flags, None, None) {
                    Ok(()) => {
                        let count = frames as usize;
                        left.clear();
                        right.clear();
                        if count > 0 {
                            left.resize(count, 0.0);
                            right.resize(count, 0.0);
                            let silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0 || data_ptr.is_null();
                            if !silent {
                                let ch = fmt.channels;
                                match fmt.sample_format {
                                    SampleFormat::F32 => {
                                        let samples = std::slice::from_raw_parts(
                                            data_ptr as *const f32,
                                            count * ch,
                                        );
                                        if ch == 1 {
                                            left.copy_from_slice(samples);
                                            right.copy_from_slice(samples);
                                        } else {
                                            for i in 0..count {
                                                let base = i * ch;
                                                left[i] = samples[base];
                                                right[i] = samples[base + 1];
                                            }
                                        }
                                    }
                                    SampleFormat::I16 => {
                                        let samples = std::slice::from_raw_parts(
                                            data_ptr as *const i16,
                                            count * ch,
                                        );
                                        let inv = 1.0 / 32768.0_f32;
                                        if ch == 1 {
                                            for i in 0..count {
                                                let s = (samples[i] as f32) * inv;
                                                left[i] = s;
                                                right[i] = s;
                                            }
                                        } else {
                                            for i in 0..count {
                                                let base = i * ch;
                                                left[i] = (samples[base] as f32) * inv;
                                                right[i] = (samples[base + 1] as f32) * inv;
                                            }
                                        }
                                    }
                                }
                            }
                            let now_ms = origin.elapsed().as_secs_f64() * 1000.0;
                            let start_ms = now_ms - (count as f64) * 1000.0 / (fmt.rate as f64);
                            analyzer.push(&left, &right, start_ms, on_frame);
                        }
                        if let Err(e) = capture_client.ReleaseBuffer(frames) {
                            result = Err(e);
                            break;
                        }
                    }
                    Err(e) => {
                        result = Err(e);
                        break;
                    }
                }
                if result.is_err() {
                    break;
                }
                packet_len = match capture_client.GetNextPacketSize() {
                    Ok(n) => n,
                    Err(e) => {
                        result = Err(e);
                        break;
                    }
                };
            }
            if result.is_err() {
                break;
            }
        }

        let _ = audio_client.Stop();
        result
    }

    pub fn spawn_capture(
        enabled: Arc<AtomicBool>,
        stop: Arc<AtomicBool>,
        mut on_frame: impl FnMut(SpectrumFrame) + Send + 'static,
    ) -> JoinHandle<()> {
        thread::Builder::new()
            .name("xj-wasapi".into())
            .spawn(move || {
                let origin = Instant::now();
                let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
                let com_ok = hr.is_ok();
                while !stop.load(Ordering::Relaxed) {
                    if !enabled.load(Ordering::Relaxed) {
                        thread::sleep(Duration::from_millis(80));
                        continue;
                    }
                    match unsafe { capture_once(&enabled, &stop, origin, &mut on_frame) } {
                        Ok(()) => {}
                        Err(err) => {
                            let wait_ms = if err.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                                500
                            } else {
                                750
                            };
                            let mut slept = 0;
                            while slept < wait_ms && !stop.load(Ordering::Relaxed) {
                                thread::sleep(Duration::from_millis(50));
                                slept += 50;
                            }
                        }
                    }
                }
                if com_ok {
                    unsafe { CoUninitialize() };
                }
            })
            .expect("failed to spawn xj-wasapi thread")
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn spawn_capture(
        _enabled: Arc<AtomicBool>,
        _stop: Arc<AtomicBool>,
        _on_frame: impl FnMut(SpectrumFrame) + Send + 'static,
    ) -> JoinHandle<()> {
        thread::spawn(|| {})
    }
}

pub use imp::spawn_capture;
