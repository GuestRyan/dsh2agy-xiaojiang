use serde::Serialize;
use std::f64::consts::PI;

#[derive(Debug, Clone, Serialize)]
pub struct SpectrumFrame {
    pub time: f64,
    pub bins: Vec<f32>,
}

/// Exact 2x64 non-uniform spectrum extractor matching upstream audio-beat-worker.js.
/// Produces 30 fps 128-dim frames with Hann window centre timestamp in milliseconds.
pub struct BandAnalyzer {
    rate: u32,
    size: usize,
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    re: Vec<f32>,
    im: Vec<f32>,
    cos_tab: Vec<f32>,
    sin_tab: Vec<f32>,
    reverse: Vec<usize>,
    window: Vec<f32>,
    edges: [usize; 65],
    cursor: usize,
    elapsed: u64,
}

impl BandAnalyzer {
    pub fn new(rate: u32) -> Self {
        let safe_rate = rate.max(8_000);
        let size = if safe_rate > 64_000 { 4096 } else { 2048 };
        let half = size / 2;
        let mut window = vec![0.0f32; size];
        let mut cos_tab = vec![0.0f32; half];
        let mut sin_tab = vec![0.0f32; half];
        let mut reverse = vec![0usize; size];

        for i in 0..size {
            let angle = 2.0 * PI * (i as f64) / (size as f64);
            window[i] = (0.5 - 0.5 * angle.cos()) as f32;
            if i < half {
                cos_tab[i] = angle.cos() as f32;
                sin_tab[i] = -angle.sin() as f32;
            }
            if i > 0 {
                reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * half);
            }
        }

        let limit = 20_000.0_f64.min((safe_rate as f64) * 0.5);
        let mut edges = [1usize; 65];
        for (i, edge) in edges.iter_mut().enumerate() {
            let t = (i as f64) / 64.0;
            let raw = (40.0 * (i as f64) + (limit - 2560.0) * t * t * t) * (size as f64) / (safe_rate as f64);
            *edge = raw.round().max(1.0).min(half as f64) as usize;
        }

        Self {
            rate: safe_rate,
            size,
            buf_l: vec![0.0; size],
            buf_r: vec![0.0; size],
            re: vec![0.0; size],
            im: vec![0.0; size],
            cos_tab,
            sin_tab,
            reverse,
            window,
            edges,
            cursor: 0,
            elapsed: 0,
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    pub fn size(&self) -> usize {
        self.size
    }

    fn compute_channel(&mut self, left_channel: bool, out: &mut [f32], offset: usize) {
        let n = self.size;
        let mask = n - 1;
        let src = if left_channel { &self.buf_l } else { &self.buf_r };
        self.im.fill(0.0);
        for i in 0..n {
            self.re[self.reverse[i]] = src[(self.cursor + i) & mask] * self.window[i];
        }
        let mut width = 2usize;
        while width <= n {
            let half = width / 2;
            let step = n / width;
            let mut base = 0usize;
            while base < n {
                for off in 0..half {
                    let i = base + off;
                    let j = i + half;
                    let k = off * step;
                    let c = self.cos_tab[k];
                    let s = self.sin_tab[k];
                    let x = self.re[j] * c - self.im[j] * s;
                    let y = self.re[j] * s + self.im[j] * c;
                    self.re[j] = self.re[i] - x;
                    self.im[j] = self.im[i] - y;
                    self.re[i] += x;
                    self.im[i] += y;
                }
                base += width;
            }
            width *= 2;
        }
        let scale = 4.0 / (n as f32);
        for band in 0..64 {
            let lo = self.edges[band];
            let hi = self.edges[band + 1];
            let mut energy = 0.0f32;
            for k in lo..hi {
                let r = self.re[k];
                let im = self.im[k];
                energy += r * r + im * im;
            }
            out[offset + band] = energy.sqrt() * scale;
        }
    }

    /// Push stereo PCM samples (`left.len() == right.len()`) starting at `start_ms`.
    /// Returns any 30 fps spectrum frames completed by this chunk.
    pub fn push(&mut self, left: &[f32], right: &[f32], start_ms: f64, emit: &mut impl FnMut(SpectrumFrame)) {
        let len = left.len().min(right.len());
        let mono_same = std::ptr::eq(left.as_ptr(), right.as_ptr());
        let mask = self.size - 1;
        let rate_u64 = self.rate as u64;
        let half_window = (self.size as f64) * 0.5;
        let ms_per_sample = 1000.0 / (self.rate as f64);

        for i in 0..len {
            let l = if left[i].is_finite() { left[i] } else { 0.0 };
            let r = if right[i].is_finite() { right[i] } else { 0.0 };
            self.buf_l[self.cursor] = l;
            self.buf_r[self.cursor] = r;
            self.cursor = (self.cursor + 1) & mask;
            self.elapsed += 30;
            if self.elapsed < rate_u64 {
                continue;
            }
            self.elapsed -= rate_u64;
            let mut bins = vec![0.0f32; 128];
            self.compute_channel(true, &mut bins, 0);
            if mono_same {
                let (lo, hi) = bins.split_at_mut(64);
                hi.copy_from_slice(lo);
            } else {
                self.compute_channel(false, &mut bins, 64);
            }
            let time = start_ms + ((i + 1) as f64 - half_window) * ms_per_sample;
            emit(SpectrumFrame { time, bins });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_30fps_128_bins_and_detects_kick_energy() {
        let rate = 48_000u32;
        let mut analyzer = BandAnalyzer::new(rate);
        assert_eq!(analyzer.size(), 2048);

        let n = rate as usize;
        let mut left = vec![0.0f32; n];
        let mut right = vec![0.0f32; n];
        for i in 0..n {
            let t = (i as f64) / (rate as f64);
            // 100 Hz tone in L, 1000 Hz tone in R
            left[i] = 0.5 * (2.0 * PI * 100.0 * t).sin() as f32;
            right[i] = 0.5 * (2.0 * PI * 1000.0 * t).sin() as f32;
        }
        let mut frames = Vec::new();
        analyzer.push(&left, &right, 1000.0, &mut |f| frames.push(f));
        assert_eq!(frames.len(), 30);
        let last = frames.last().unwrap();
        assert_eq!(last.bins.len(), 128);
        let low_l: f32 = last.bins[0..6].iter().sum();
        let mid_l: f32 = last.bins[10..30].iter().sum();
        let low_r: f32 = last.bins[64..70].iter().sum();
        let mid_r: f32 = last.bins[74..94].iter().sum();
        assert!(low_l > mid_l * 3.0, "expected strong 100Hz in L low bands: {low_l} vs {mid_l}");
        assert!(mid_r > low_r * 3.0, "expected strong 1000Hz in R mid bands: {mid_r} vs {low_r}");
        assert!(last.time > 1900.0 && last.time < 2050.0);
    }

    #[test]
    fn uses_4096_fft_above_64k() {
        let analyzer = BandAnalyzer::new(96_000);
        assert_eq!(analyzer.size(), 4096);
    }
}
