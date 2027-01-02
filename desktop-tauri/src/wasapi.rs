use crate::spectrum::{BandAnalyzer, SpectrumFrame};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const SILENCE_PUSH_INTERVAL_MS: u64 = 33; // ~30 fps zero frames so PLL decays cleanly

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SampleFormat {
    F32,
    I16,
    I24,
    I32,
}

impl SampleFormat {
    pub fn bytes_per_sample(self) -> usize {
        match self {
            SampleFormat::F32 | SampleFormat::I32 => 4,
            SampleFormat::I24 => 3,
            SampleFormat::I16 => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AudioFormat {
    pub rate: u32,
    pub channels: usize,
    pub sample_format: SampleFormat,
}

/// Compute number of silent samples to feed into BandAnalyzer for `elapsed_ms` at `rate`.
/// Clamped to at most 100 ms per call to avoid bursts after sleep/suspend.
pub fn silence_samples_for_interval(elapsed_ms: u64, rate: u32) -> usize {
    let clamped_ms = elapsed_ms.min(100) as u64;
    let safe_rate = rate.max(8_000) as u64;
    ((safe_rate * clamped_ms) / 1000).max(1) as usize
}

#[inline]
fn sanitize_sample(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Downmix interleaved channel samples into stereo `(l, r)`.
/// For >2ch (e.g. 5.1 / 7.1), mixes FC (ch2) at 0.5, LFE (ch3) at 0.35, and remaining pairs at 0.5.
#[inline]
pub fn downmix_channels_to_stereo(frame: &[f32]) -> (f32, f32) {
    let ch = frame.len();
    if ch == 0 {
        return (0.0, 0.0);
    }
    if ch == 1 {
        let s = sanitize_sample(frame[0]);
        return (s, s);
    }
    let mut l = sanitize_sample(frame[0]);
    let mut r = sanitize_sample(frame[1]);
    if ch > 2 {
        let fc = sanitize_sample(frame[2]);
        l += fc * 0.5;
        r += fc * 0.5;
        if ch > 3 {
            let lfe = sanitize_sample(frame[3]);
            l += lfe * 0.35;
            r += lfe * 0.35;
        }
        let mut idx = 4;
        while idx < ch {
            l += sanitize_sample(frame[idx]) * 0.5;
            if idx + 1 < ch {
                r += sanitize_sample(frame[idx + 1]) * 0.5;
            } else {
                r += sanitize_sample(frame[idx]) * 0.25;
            }
            idx += 2;
        }
        // Normalize modestly so 5.1/7.1 full-scale mixes don't clip excessively
        let gain = 1.0 / (1.0 + 0.25 * ((ch - 2) as f32).min(4.0));
        l *= gain;
        r *= gain;
    }
    (l.clamp(-1.0, 1.0), r.clamp(-1.0, 1.0))
}

pub fn decode_interleaved_to_stereo(
    bytes: &[u8],
    frames: usize,
    fmt: AudioFormat,
    left: &mut Vec<f32>,
    right: &mut Vec<f32>,
) {
    left.clear();
    right.clear();
    if frames == 0 || fmt.channels == 0 {
        return;
    }
    let bps = fmt.sample_format.bytes_per_sample();
    let frame_stride = fmt.channels.saturating_mul(bps);
    if frame_stride == 0 || bytes.len() < frames.saturating_mul(frame_stride) {
        left.resize(frames, 0.0);
        right.resize(frames, 0.0);
        return;
    }
    left.reserve(frames);
    right.reserve(frames);
    let mut scratch = [0.0f32; 16];
    let ch = fmt.channels;
    let use_ch = ch.min(scratch.len());

    for i in 0..frames {
        let base = i * frame_stride;
        for c in 0..use_ch {
            let off = base + c * bps;
            scratch[c] = match fmt.sample_format {
                SampleFormat::F32 => f32::from_le_bytes([
                    bytes[off],
                    bytes[off + 1],
                    bytes[off + 2],
                    bytes[off + 3],
                ]),
                SampleFormat::I16 => {
                    (i16::from_le_bytes([bytes[off], bytes[off + 1]]) as f32) / 32768.0
                }
                SampleFormat::I24 => {
                    let v = (bytes[off] as i32)
                        | ((bytes[off + 1] as i32) << 8)
                        | ((bytes[off + 2] as i32) << 16);
                    let signed = (v << 8) >> 8;
                    (signed as f32) / 8_388_608.0
                }
                SampleFormat::I32 => {
                    (i32::from_le_bytes([
                        bytes[off],
                        bytes[off + 1],
                        bytes[off + 2],
                        bytes[off + 3],
                    ]) as f32)
                        / 2_147_483_648.0
                }
            };
        }
        let (l, r) = downmix_channels_to_stereo(&scratch[..use_ch]);
        left.push(l);
        right.push(r);
    }
}

/// Parse raw WAVEFORMATEX / WAVEFORMATEXTENSIBLE byte header safely.
pub fn parse_wave_format_bytes(raw: &[u8]) -> Option<AudioFormat> {
    if raw.len() < 18 {
        return None;
    }
    let tag = u16::from_le_bytes([raw[0], raw[1]]);
    let channels = u16::from_le_bytes([raw[2], raw[3]]) as usize;
    let rate = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
    let block_align = u16::from_le_bytes([raw[12], raw[13]]) as usize;
    let bits = u16::from_le_bytes([raw[14], raw[15]]);
    let cb_size = u16::from_le_bytes([raw[16], raw[17]]) as usize;

    if channels == 0 || channels > 32 || !(8_000..=384_000).contains(&rate) {
        return None;
    }

    const WAVE_FORMAT_PCM: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SUBTYPE_PCM: [u8; 16] = [
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b,
        0x71,
    ];
    const SUBTYPE_FLOAT: [u8; 16] = [
        0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b,
        0x71,
    ];

    let sample_format = if tag == WAVE_FORMAT_IEEE_FLOAT && bits == 32 {
        SampleFormat::F32
    } else if tag == WAVE_FORMAT_PCM {
        match bits {
            16 => SampleFormat::I16,
            24 => SampleFormat::I24,
            32 => SampleFormat::I32,
            _ => return None,
        }
    } else if tag == WAVE_FORMAT_EXTENSIBLE && cb_size >= 22 && raw.len() >= 40 {
        let sub = &raw[24..40];
        if sub == SUBTYPE_FLOAT && bits == 32 {
            SampleFormat::F32
        } else if sub == SUBTYPE_PCM {
            match bits {
                16 => SampleFormat::I16,
                24 => SampleFormat::I24,
                32 => SampleFormat::I32,
                _ => return None,
            }
        } else {
            return None;
        }
    } else {
        return None;
    };

    if block_align < channels.saturating_mul(sample_format.bytes_per_sample()) {
        return None;
    }

    Some(AudioFormat {
        rate,
        channels,
        sample_format,
    })
}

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

    unsafe fn parse_format(pwfx: *const WAVEFORMATEX) -> Option<AudioFormat> {
        if pwfx.is_null() {
            return None;
        }
        let wfx = &*pwfx;
        let len = std::mem::size_of::<WAVEFORMATEX>().saturating_add(wfx.cbSize as usize);
        let bytes = std::slice::from_raw_parts(pwfx as *const u8, len.min(128));
        parse_wave_format_bytes(bytes)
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
        let fmt = match parse_format(pwfx) {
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
        let mut last_feed_at = Instant::now();
        let bps = fmt.sample_format.bytes_per_sample();
        let frame_stride = fmt.channels.saturating_mul(bps);

        while !stop.load(Ordering::Relaxed) && enabled.load(Ordering::Relaxed) {
            let mut packet_len = match capture_client.GetNextPacketSize() {
                Ok(n) => n,
                Err(e) => {
                    result = Err(e);
                    break;
                }
            };

            if packet_len == 0 {
                // Push silent zero blocks at ~30 fps when nothing renders so PLL decays cleanly.
                let elapsed_ms = last_feed_at.elapsed().as_millis() as u64;
                if elapsed_ms >= SILENCE_PUSH_INTERVAL_MS {
                    let count = silence_samples_for_interval(elapsed_ms, fmt.rate);
                    left.clear();
                    right.clear();
                    left.resize(count, 0.0);
                    right.resize(count, 0.0);
                    let now_ms = origin.elapsed().as_secs_f64() * 1000.0;
                    let start_ms = now_ms - (count as f64) * 1000.0 / (fmt.rate as f64);
                    analyzer.push(&left, &right, start_ms, on_frame);
                    last_feed_at = Instant::now();
                } else {
                    thread::sleep(Duration::from_millis(10));
                }
                continue;
            }

            while packet_len > 0 && !stop.load(Ordering::Relaxed) && enabled.load(Ordering::Relaxed)
            {
                let mut data_ptr = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                match capture_client.GetBuffer(&mut data_ptr, &mut frames, &mut flags, None, None) {
                    Ok(()) => {
                        let count = frames as usize;
                        if count > 0 {
                            let silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                                || data_ptr.is_null();
                            if silent {
                                left.clear();
                                right.clear();
                                left.resize(count, 0.0);
                                right.resize(count, 0.0);
                            } else {
                                let byte_len = count.saturating_mul(frame_stride);
                                let raw = std::slice::from_raw_parts(
                                    data_ptr as *const u8,
                                    byte_len,
                                );
                                decode_interleaved_to_stereo(
                                    raw,
                                    count,
                                    fmt,
                                    &mut left,
                                    &mut right,
                                );
                            }
                            let now_ms = origin.elapsed().as_secs_f64() * 1000.0;
                            let start_ms = now_ms - (count as f64) * 1000.0 / (fmt.rate as f64);
                            analyzer.push(&left, &right, start_ms, on_frame);
                            last_feed_at = Instant::now();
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
                let mut err_count: u32 = 0;
                while !stop.load(Ordering::Relaxed) {
                    if !enabled.load(Ordering::Relaxed) {
                        err_count = 0;
                        thread::sleep(Duration::from_millis(80));
                        continue;
                    }
                    match unsafe { capture_once(&enabled, &stop, origin, &mut on_frame) } {
                        Ok(()) => {
                            err_count = 0;
                        }
                        Err(err) => {
                            err_count = err_count.saturating_add(1);
                            if err_count == 1 || err_count % 10 == 0 {
                                eprintln!(
                                    "[xiaojiang-desktop] wasapi capture retry #{err_count} (hr=0x{:08x})",
                                    err.code().0 as u32
                                );
                            }
                            let wait_ms = if err.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                                500
                            } else {
                                750
                            };
                            let mut slept = 0;
                            while slept < wait_ms
                                && !stop.load(Ordering::Relaxed)
                                && enabled.load(Ordering::Relaxed)
                            {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wfx(tag: u16, ch: u16, rate: u32, bits: u16, cb_size: u16, sub: Option<[u8; 16]>) -> Vec<u8> {
        let block_align = ch * (bits / 8);
        let byte_rate = rate * (block_align as u32);
        let mut buf = vec![0u8; 18 + cb_size as usize];
        buf[0..2].copy_from_slice(&tag.to_le_bytes());
        buf[2..4].copy_from_slice(&ch.to_le_bytes());
        buf[4..8].copy_from_slice(&rate.to_le_bytes());
        buf[8..12].copy_from_slice(&byte_rate.to_le_bytes());
        buf[12..14].copy_from_slice(&block_align.to_le_bytes());
        buf[14..16].copy_from_slice(&bits.to_le_bytes());
        buf[16..18].copy_from_slice(&cb_size.to_le_bytes());
        if let Some(g) = sub {
            buf[24..40].copy_from_slice(&g);
        }
        buf
    }

    #[test]
    fn silence_samples_matches_30fps_and_clamps_burst() {
        assert_eq!(silence_samples_for_interval(33, 48_000), 1584);
        assert_eq!(silence_samples_for_interval(5000, 48_000), 4800);
        assert_eq!(silence_samples_for_interval(0, 48_000), 1);
    }

    #[test]
    fn parses_pcm_float_and_extensible_formats() {
        let sub_float: [u8; 16] = [
            0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38,
            0x9b, 0x71,
        ];
        let sub_pcm: [u8; 16] = [
            0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38,
            0x9b, 0x71,
        ];
        assert_eq!(
            parse_wave_format_bytes(&make_wfx(3, 2, 48_000, 32, 0, None)),
            Some(AudioFormat { rate: 48_000, channels: 2, sample_format: SampleFormat::F32 })
        );
        assert_eq!(
            parse_wave_format_bytes(&make_wfx(1, 2, 44_100, 16, 0, None)),
            Some(AudioFormat { rate: 44_100, channels: 2, sample_format: SampleFormat::I16 })
        );
        assert_eq!(
            parse_wave_format_bytes(&make_wfx(1, 1, 48_000, 24, 0, None)),
            Some(AudioFormat { rate: 48_000, channels: 1, sample_format: SampleFormat::I24 })
        );
        assert_eq!(
            parse_wave_format_bytes(&make_wfx(0xFFFE, 6, 48_000, 32, 22, Some(sub_float))),
            Some(AudioFormat { rate: 48_000, channels: 6, sample_format: SampleFormat::F32 })
        );
        assert_eq!(
            parse_wave_format_bytes(&make_wfx(0xFFFE, 2, 96_000, 32, 22, Some(sub_pcm))),
            Some(AudioFormat { rate: 96_000, channels: 2, sample_format: SampleFormat::I32 })
        );
        // Reject invalid channel count / zero rate / truncated header
        assert!(parse_wave_format_bytes(&make_wfx(3, 0, 48_000, 32, 0, None)).is_none());
        assert!(parse_wave_format_bytes(&make_wfx(3, 2, 0, 32, 0, None)).is_none());
        assert!(parse_wave_format_bytes(&[0u8; 8]).is_none());
    }

    #[test]
    fn downmixes_multichannel_and_sanitizes_non_finite() {
        assert_eq!(downmix_channels_to_stereo(&[0.5]), (0.5, 0.5));
        assert_eq!(downmix_channels_to_stereo(&[f32::NAN, f32::INFINITY]), (0.0, 0.0));
        // 5.1 with center & LFE energy only should produce non-zero stereo output
        let (l, r) = downmix_channels_to_stereo(&[0.0, 0.0, 0.8, 0.4, 0.0, 0.0]);
        assert!(l > 0.2 && r > 0.2 && (l - r).abs() < 1e-6);
        // 7.1 surround side channels preserve L/R separation
        let (l2, r2) = downmix_channels_to_stereo(&[0.0, 0.0, 0.0, 0.0, 0.8, 0.0, 0.0, 0.0]);
        assert!(l2 > r2);
    }

    #[test]
    fn decodes_i16_i24_i32_and_f32_interleaved() {
        let mut l = Vec::new();
        let mut r = Vec::new();

        // I24: +0.5 on L, -0.5 on R
        let mut b24 = Vec::new();
        let p = 0x400000i32;
        let n = -0x400000i32;
        b24.extend_from_slice(&[p as u8, (p >> 8) as u8, (p >> 16) as u8]);
        b24.extend_from_slice(&[n as u8, (n >> 8) as u8, (n >> 16) as u8]);
        decode_interleaved_to_stereo(
            &b24,
            1,
            AudioFormat { rate: 48_000, channels: 2, sample_format: SampleFormat::I24 },
            &mut l,
            &mut r,
        );
        assert!((l[0] - 0.5).abs() < 1e-4);
        assert!((r[0] + 0.5).abs() < 1e-4);

        // I32
        let mut b32 = Vec::new();
        b32.extend_from_slice(&1_073_741_824i32.to_le_bytes());
        b32.extend_from_slice(&(-1_073_741_824i32).to_le_bytes());
        decode_interleaved_to_stereo(
            &b32,
            1,
            AudioFormat { rate: 48_000, channels: 2, sample_format: SampleFormat::I32 },
            &mut l,
            &mut r,
        );
        assert!((l[0] - 0.5).abs() < 1e-4);
        assert!((r[0] + 0.5).abs() < 1e-4);

        // Truncated buffer produces silence instead of panicking
        decode_interleaved_to_stereo(
            &[0u8; 2],
            4,
            AudioFormat { rate: 48_000, channels: 2, sample_format: SampleFormat::F32 },
            &mut l,
            &mut r,
        );
        assert_eq!(l, vec![0.0; 4]);
        assert_eq!(r, vec![0.0; 4]);
    }

    #[test]
    fn silence_frames_decay_analyzer_output() {
        let mut analyzer = BandAnalyzer::new(48_000);
        let n = 48_000usize;
        let tone: Vec<f32> = (0..n)
            .map(|i| 0.5 * (2.0 * std::f64::consts::PI * 100.0 * (i as f64) / 48_000.0).sin() as f32)
            .collect();
        let mut frames = Vec::new();
        analyzer.push(&tone, &tone, 0.0, &mut |f| frames.push(f));
        let peak_energy: f32 = frames.last().unwrap().bins.iter().sum();
        assert!(peak_energy > 0.1);

        // Feed 33 ms silent blocks repeatedly (simulating the fixed packet_len==0 branch)
        let chunk = silence_samples_for_interval(SILENCE_PUSH_INTERVAL_MS, 48_000);
        let zeros = vec![0.0f32; chunk];
        for k in 0..8 {
            let start_ms = 1000.0 + (k as f64) * 33.0;
            analyzer.push(&zeros, &zeros, start_ms, &mut |f| frames.push(f));
        }
        let silent_energy: f32 = frames.last().unwrap().bins.iter().sum();
        assert!(silent_energy < 1e-4, "expected decayed silence, got {silent_energy}");
    }
}
