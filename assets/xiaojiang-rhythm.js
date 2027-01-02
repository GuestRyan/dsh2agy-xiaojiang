// Xiaojiang music rhythm engine (pure local signal processing, zero audio persisted).
// Ported from upstream continuous beat-clock PLL + 4/4 accent grid and beat output scheduler.
(function (root) {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const normalizeTempoScale = (v) => {
    const n = Number(v);
    return n === 0.5 || n === 2 ? n : 1;
  };

  function createXiaojiangTempo(tempoOpts = {}) {
    const resampleIntervalMs = clamp(Number(tempoOpts.resampleIntervalMs) || 10000, 2000, 60000);
    const onResample = typeof tempoOpts.onResample === 'function' ? tempoOpts.onResample : null;
    const Score = (() => {
      function pace(period) {
        return period > 60000 / 52 ? 0.5 : period <= 60000 / 176 ? 2 : 1;
      }
      function grid(b) {
        const multiple = pace(b.firstPeriod ?? b.period);
        const position = (b.position ?? b.phase ?? 0) / multiple - (b.barOrigin ?? 0);
        const period = b.period * multiple;
        const strength = b.age === undefined ? (b.strength ?? 1) : Math.min(1, b.age / period);
        return { period, bpm: 60000 / period, position, phase: position - Math.floor(position), strength, quality: b.quality };
      }
      return { pace, grid };
    })();

    const Meter = (() => {
      const N = 600, hop = 1000 / 30, channels = 5, weight = [1.38, 1.18, 1, 0.88, 0.85];
      const seq = Array.from({ length: channels }, () => new Float32Array(N));
      const attacks = Array.from({ length: channels }, () => new Float32Array(N));
      const prevAttack = new Float32Array(channels), prevLevel = new Float32Array(channels);
      const dynamics = Array.from({ length: channels }, () => new Float32Array(N));
      const prev = new Float32Array(channels), corr = new Float32Array(144), lowCorr = new Float32Array(144);
      const buf = new Float32Array(N), accent = new Float32Array(N), fold = new Float32Array(24);
      let lastEvidence, witness;
      let n, at, next, lastCheck, current, checked, harmonicAt, harmonic;
      function reset() {
        witness = null; lastEvidence = -Infinity;
        n = 0; at = next = lastCheck = checked = harmonicAt = -Infinity; current = harmonic = null;
      }
      reset();
      function push(values, now, rises = values, level = rises, resuming = false) {
        if (!Number.isFinite(at) || now - at > (resuming ? 5400 : 780) || now < at) {
          reset(); prev.set(values); prevAttack.set(rises); prevLevel.set(level); next = now;
        }
        while (next <= now + 0.02) {
          const w = now > at && Number.isFinite(at) ? Math.max(0, Math.min(1, (next - at) / (now - at))) : 1;
          for (let j = 0; j < channels; j++) {
            const hole = now - at > 110 && now - next > hop && Number.isFinite(at);
            seq[j][n % N] = hole ? 0 : prev[j] + w * (values[j] - prev[j]);
            dynamics[j][n % N] = hole ? prevLevel[j] : prevLevel[j] + w * (level[j] - prevLevel[j]);
            attacks[j][n % N] = hole ? 0 : prevAttack[j] + w * (rises[j] - prevAttack[j]);
          }
          n++; next += hop;
        }
        prev.set(values); prevAttack.set(rises); prevLevel.set(level); at = now;
      }
      function articulated() {
        const len = Math.min(112, n);
        if (len < 48) return true;
        let a = 0, b = 0, low = 0, mid = 0, high = 0;
        for (let i = n - len; i < n; i++) {
          const j = i % N;
          const x = 2 * dynamics[0][j] + 4 * dynamics[1][j];
          const y = 8 * dynamics[2][j] + 16 * dynamics[3][j];
          const z = 34 * dynamics[4][j];
          low += x; mid += y; high += z;
          const v = x + y + z;
          a += v; b += v * v;
        }
        const min = Math.min(low / 6, mid / 24, high / 34);
        const max = Math.max(low / 6, mid / 24, high / 34);
        return b * len > a * a * (max > min * 1.45 ? 1.0002 : 1.0056);
      }
      function sampleFrom(arr, lag) {
        const i = Math.floor(lag), w = lag - i;
        if (i < 0 || i + 1 >= arr.length) return 0;
        return (1 - w) * arr[i] + w * arr[i + 1];
      }
      function sample(lag) {
        return sampleFrom(corr, lag);
      }
      function matches(p, seconds = 1.15) {
        const step = p / hop, len = Math.max(24, Math.round(seconds * 30));
        if (n < len + Math.ceil(4 * step)) return null;
        let fit = 0, sum = 0;
        for (let j = 0; j < channels; j++) {
          let ab = 0, a = 0, b = 0, aa = 0, bb = 0;
          const s = seq[j];
          for (let i = n - len; i < n; i++) {
            const x = s[i % N];
            let y = 0;
            for (let k = 1; k <= 4; k++) {
              const t = i - k * step, l = Math.floor(t);
              y += (s[l % N] * (1 - (t - l)) + s[(l + 1) % N] * (t - l)) * (k === 3 ? 0.67 : 1);
            }
            a += x; b += y; aa += x * x; bb += y * y; ab += x * y;
          }
          const power = Math.sqrt(Math.max(0, (aa - a * a / len) * (bb - b * b / len)));
          if (power < 0.012) continue;
          fit += weight[j] * (ab - a * b / len) / power;
          sum += weight[j];
        }
        return sum ? fit / sum : 0;
      }
      function trim() {
        if (n > 50) {
          for (const s of [...seq, ...attacks, ...dynamics]) {
            for (let i = 0; i < 50; i++) buf[i] = s[(n - 50 + i) % N];
            s.set(buf.subarray(0, 50));
          }
          n = 50;
        }
        current = harmonic = witness = null;
        lastCheck = harmonicAt = lastEvidence = -Infinity;
      }
      function estimate(period, zero, maxFrames = 296) {
        const limit = Math.min(N, Math.max(112, Number(maxFrames) || 296));
        const size = Math.min(limit, n), start = n - size, last = next - hop;
        if (size < 112) return null;
        corr.fill(0); lowCorr.fill(0); accent.fill(0);
        let weights = 0, lowWeights = 0;
        for (let j = 0; j < channels; j++) {
          const src = seq[j];
          let sum = 0;
          for (let i = 0; i < size; i++) sum += buf[i] = src[(start + i) % N];
          const mean = sum / size;
          let sq = 0;
          for (let i = 0; i < size; i++) { const x = buf[i] - mean; buf[i] = x; sq += x * x; }
          const dev = Math.sqrt(sq / size);
          if (dev < 0.018 || dev < mean * 0.21) continue;
          const w = weight[j] * Math.min(1, dev / 0.15);
          let energy = 0;
          for (let i = 0; i < size; i++) {
            const x = buf[i] = Math.max(-2.4, Math.min(3.5, buf[i] / dev));
            energy += x * x;
            accent[i] += w * Math.max(0, x);
          }
          weights += w;
          const isLow = j <= 1;
          if (isLow) lowWeights += w;
          for (let k = 8; k < corr.length; k++) {
            let r = 0;
            for (let i = k; i < size; i++) r += buf[i] * buf[i - k];
            const contrib = w * r / energy * size / (size - k);
            corr[k] += contrib;
            if (isLow) lowCorr[k] += contrib;
          }
        }
        if (weights < 0.9) return null;
        for (let k = 0; k < corr.length; k++) {
          corr[k] /= weights;
          if (lowWeights > 0) lowCorr[k] /= lowWeights;
        }
        let best = 0, p = 0, confidence = 0;
        const mature = size >= 200;
        for (let bpm = 54; bpm <= 186; bpm++) {
          const lag = 1800 / bpm;
          if (size < lag * 5.2 || 4 * lag >= corr.length - 1) continue;
          const a = sample(lag), b = sample(2 * lag), c = sample(3 * lag), d = sample(4 * lag);
          const recurrence = a * 0.31 + b * 0.27 + c * 0.17 + d * 0.25;
          if (Math.min(a, b, c, d) < -0.078) continue;
          if (mature) {
            if (a < 0.035 || Math.max(b, d) < 0.085 || a + b + c < 0.13) continue;
          } else if (a < 0.07 || Math.max(b, d) < 0.10 || a + b + c < 0.19) continue;
          const close = period && Math.abs(lag * hop / period - 1) < 0.038;
          const score = recurrence * (1 - 0.035 * Math.abs(Math.log2(bpm / 117))) * (close ? 1.28 : 1);
          if (score > best) { best = score; p = lag; confidence = recurrence; }
        }
        if (p && lowWeights > 0.25) {
          const bestBpm = 1800 / p;
          const halfLag = 2 * p;
          if (bestBpm >= 108 && bestBpm / 2 >= 54 && size >= halfLag * 5.2 && 4 * halfLag < corr.length - 1) {
            const ha = sample(halfLag), hb = sample(2 * halfLag), hc = sample(3 * halfLag), hd = sample(4 * halfLag);
            const halfRec = ha * 0.31 + hb * 0.27 + hc * 0.17 + hd * 0.25;
            const low1 = sampleFrom(lowCorr, p);
            const low2 = sampleFrom(lowCorr, halfLag);
            const halfStrong = ha >= 0.08 && Math.min(ha, hb, hc, hd) >= -0.078 && halfRec >= confidence * 0.72 && halfRec >= 0.10;
            if (halfStrong && ha > sample(p) * 1.15 && low2 > 0.16 && low2 > low1 * 1.55 + 0.10) {
              p = halfLag;
              confidence = Math.max(confidence, halfRec);
            }
          }
        }
        const follow = period && Math.abs(p * hop / period - 1) < 0.036;
        if (!p || confidence < (mature ? (follow ? 0.078 : 0.104) : (follow ? 0.122 : 0.20))) return null;
        fold.fill(0);
        for (let i = 1; i < size - 1; i++) {
          if (accent[i] < accent[i - 1] || accent[i] <= accent[i + 1]) continue;
          const x = (size - 1 - i) / p;
          const f = (x - Math.floor(x)) * fold.length, k = Math.floor(f);
          const w = Math.min(2.5, accent[i] / weights);
          fold[k] += w * (1 - (f - k));
          fold[(k + 1) % fold.length] += w * (f - k);
        }
        let pos = 0, top = 0;
        for (let i = 0; i < 24; i++) {
          let value = 0;
          for (let k = -3; k <= 3; k++) value += fold[(i + k + 24) % 24] * (1 - k * k / 12);
          if (follow) {
            const off = (last - zero) / (p * hop) - i / 24;
            if (Math.abs(off - Math.round(off)) < 0.09) value *= 1.37;
          }
          if (value > top) { top = value; pos = i / 24; }
        }
        let count = 0, span = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, ss = 0, syy = 0, recent = -1;
        for (let k = 0; (k + pos) * p < size - 0.5; k++) {
          const x = size - 1 - (k + pos) * p, r = p * 0.144;
          let i = -1, power = 0.40 * weights;
          for (let h = Math.max(1, Math.ceil(x - r)); h <= Math.min(size - 2, x + r); h++) {
            const v = accent[h] * (1 - 0.36 * ((h - x) / r) ** 2);
            if (v > power && accent[h] >= accent[h - 1] && accent[h] > accent[h + 1]) { i = h; power = v; }
          }
          if (x < size - 2) span++;
          if (i === -1) continue;
          if (recent === -1) recent = k;
          const y = size - 1 - i, w = Math.min(power / weights, 2.15);
          count++; ss += w; sx += w * k; sy += w * y; sxx += w * k * k; sxy += w * k * y; syy += w * y * y;
        }
        if (count < 5 || count < span * (mature ? (follow ? 0.5 : 0.58) : (follow ? 0.54 : 0.68)) || recent > 1) return null;
        const pitch = (ss * sxy - sx * sy) / (ss * sxx - sx * sx), y0 = (sy - pitch * sx) / ss;
        const rms = Math.sqrt(Math.max(0, (syy - y0 * sy - pitch * sxy) / ss));
        if (Math.abs(pitch / p - 1) > 0.028 || rms > Math.min(1.21, p * 0.08)) return null;
        return { p: pitch * hop, weak: confidence < 0.18, confidence, root: last - (recent * pitch + y0) * hop, q: Math.min(1, 0.3 + confidence + count / span * 0.33) };
      }
      function read(now, period, zero) {
        if (now - lastCheck >= 230) {
          lastCheck = now; current = estimate(period, zero); if (current) checked = now;
        }
        return current && now - checked < 330 ? current : null;
      }
      const power = new Float64Array(188), coef = new Float64Array(375);
      for (let i = 0; i < coef.length; i++) coef[i] = 2 * Math.cos(2 * Math.PI * i / 900);
      const accentWeight = [0.8, 0.8, 0.8, 1, 1.15];
      function subdivisions(period, zero) {
        const size = Math.min(240, n), first = n - size;
        if (size < 165) return null;
        accent.fill(0);
        for (let j = 0; j < channels; j++) {
          const stream = attacks[j];
          let m = 0, v = 0;
          for (let k = 0; k < size; k++) { const x = stream[(first + k) % N]; m += x; v += x * x; }
          m /= size; const sd = Math.sqrt(Math.max(0, v / size - m * m));
          if (sd < 0.00004) continue;
          for (let k = 0; k < size; k++) {
            const a = (stream[(first + k) % N] - m) / sd;
            accent[k] += accentWeight[j] * Math.max(-2.2, Math.min(3.5, a));
          }
        }
        let energy = 0;
        for (let k = 0; k < size; k++) energy += accent[k] * accent[k];
        if (energy < size * 0.8) return null;
        function strength(index) {
          const c = coef[index]; let a = 0, b = 0;
          for (let k = 0; k < size; k++) { const x = accent[k] + c * a - b; b = a; a = x; }
          return Math.max(0, a * a + b * b - c * a * b) / energy;
        }
        let best = 0, tempo = 0;
        for (let i = 65; i <= 187; i++) {
          const a = strength(i), b = strength(2 * i);
          const value = power[i] = Math.sqrt(a * b);
          const same = period && Math.abs(i * period / 60000 - 1) < 0.026;
          if (i === 65 || i === 187 || Math.min(a, b) < (same ? 1.75 : 2.95)) continue;
          const score = value * (same ? 1.45 : 1);
          if (score > best) { best = score; tempo = i; }
        }
        if (!tempo || best < Math.max(4.8, 5.9 * size / 240)) return null;
        const l = power[tempo - 1], m = power[tempo], r = power[tempo + 1];
        const bpm = tempo + fractionalPeak(l, m, r);
        const p = 60000 / bpm, omega = Math.PI * 2 * hop / p;
        let c = 0, s = 0, u = 0, v = 0, c4 = 0, s4 = 0, tailEnergy = 0;
        let tc = 0, ts = 0, tc4 = 0, ts4 = 0;
        let rc = 0, rs = 0, rc4 = 0, rs4 = 0, barEnergy = 0;
        let ac = 0, as = 0, ac4 = 0, as4 = 0, earlyEnergy = 0;
        for (let k = 0; k < size; k++) {
          const t = (k - size + 1) * omega, x = Math.cos(t), y = Math.sin(t), val = accent[k];
          const x2 = x * x - y * y, y2 = 2 * x * y, x4 = x2 * x2 - y2 * y2, y4 = 2 * x2 * y2;
          c += val * x2; s += val * y2; c4 += val * x4; s4 += val * y4;
          if (k >= size - 46) { tc += val * x2; ts += val * y2; tc4 += val * x4; ts4 += val * y4; tailEnergy += val * val; }
          if (k >= size - 72) { rc += val * x2; rs += val * y2; rc4 += val * x4; rs4 += val * y4; barEnergy += val * val; }
          if (2 * k < size) { ac += val * x2; as += val * y2; ac4 += val * x4; as4 += val * y4; earlyEnergy += val * val; }
          u += val * x; v += val * y;
        }
        const n2 = Math.hypot(c, s), n4 = Math.hypot(c4, s4);
        const early = ((c * ac + s * as) / n2 + (c4 * ac4 + s4 * as4) / n4);
        const late = n2 + n4 - early;
        const recent = ((c * tc + s * ts) / n2 + (c4 * tc4 + s4 * ts4) / n4) / Math.sqrt(tailEnergy + 0.01);
        const phrase = ((c * rc + s * rs) / n2 + (c4 * rc4 + s4 * rs4) / n4) / Math.sqrt(barEnergy + 0.01);
        if (!period && (early < 2.4 * Math.sqrt(earlyEnergy) || late < 2.4 * Math.sqrt(energy - earlyEnergy) || recent < 1.35)) return null;
        const last = next - hop, half = Math.atan2(s, c) / 2;
        let root = last + half * p / (Math.PI * 2);
        if (period && Math.abs(p / period - 1) < 0.03) {
          const d = (root - zero) / period;
          if (Math.abs(d - Math.round(d)) > 0.25) root -= p * 0.5;
        } else if (u * Math.cos(half) + v * Math.sin(half) < 0) root -= p * 0.5;
        if (root > last) root -= p;
        return { p, root, recent, phrase, subdivision: true, weak: m < 7.4, q: Math.min(0.94, 0.56 + 0.035 * m) };
      }
      function pulse(now, period, zero) {
        if (now - harmonicAt > 310) { harmonicAt = now; harmonic = subdivisions(period, zero); }
        return harmonic && harmonic.recent > 0.72 ? harmonic : null;
      }
      function supports(now, period, zero) {
        pulse(now, period, zero);
        const a = harmonic;
        if (!a || a.q <= 0.75 || Math.abs(a.p / period - 1) >= 0.024) return false;
        return a.recent > 0.82 || (a.recent > -0.15 && a.phrase > (a.recent > 0 ? 1.4 : 2.1) && Math.abs(a.p / period - 1) < 0.011);
      }
      const L = 1024, re = new Float64Array(L), im = new Float64Array(L);
      const cos = new Float64Array(L / 2), sin = new Float64Array(L / 2), reverse = new Uint16Array(L);
      const peaks = new Float64Array(L / 2), ranks = new Float64Array(175);
      for (let i = 0; i < L / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / L); sin[i] = Math.sin(2 * Math.PI * i / L); }
      for (let i = 1; i < L; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (L >> 1));
      function accumulate(signal, size, w, energy) {
        re.fill(0); im.fill(0);
        for (let j = 0; j < size; j++) re[reverse[j]] = signal[j];
        for (let step = 1; step < L; step *= 2) {
          const hopIndex = L / (2 * step);
          for (let j = 0; j < L; j += step * 2) {
            for (let a = j, k = 0; a < j + step; a++, k += hopIndex) {
              const b = a + step, x = cos[k] * re[b] + sin[k] * im[b], y = cos[k] * im[b] - sin[k] * re[b];
              re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
            }
          }
        }
        for (let k = 1; k < L / 2; k++) peaks[k] += w * (re[k] * re[k] + im[k] * im[k]) / energy;
      }
      function bin(rate) {
        const x = rate * L / 1800, j = Math.floor(x);
        return peaks[j] + (x - j) * (peaks[j + 1] - peaks[j]);
      }
      function fractionalPeak(l, m, r) {
        const curvature = 2 * m - l - r;
        return curvature > 1e-6 ? Math.max(-0.5, Math.min(0.5, 0.5 * (r - l) / curvature)) : 0;
      }
      function rank(bpm) {
        const a = bin(bpm), b = bin(2 * bpm), c = bin(3 * bpm), d = bin(4 * bpm);
        return Math.sqrt(b * d) + 0.28 * Math.sqrt(a * b) + 0.22 * Math.sqrt(c * d) + 0.19 * Math.sqrt(a * c) + 0.16 * Math.max(a, b);
      }
      const bars = new Float32Array(344), levels = new Float32Array(N), prefix = new Float64Array(N + 1);
      const patternRanks = new Float32Array(176);
      function pattern(first, size) {
        if (size < 278) return null;
        bars.fill(0);
        let count = 0;
        for (const s of dynamics) {
          let mean = 0;
          for (let i = 0; i < size; i++) mean += levels[i] = s[(first + i) % N];
          mean /= size;
          if (mean < 0.0001) continue;
          for (let i = 0; i < size; i++) {
            levels[i] = Math.log(levels[i] + 0.75 * mean + 0.00001);
            prefix[i + 1] = prefix[i] + levels[i];
          }
          let energy = 0;
          for (let i = 0; i < size; i++) {
            const l = Math.max(0, i - 9), r = Math.min(size, i + 10);
            const v = levels[i] - (prefix[r] - prefix[l]) / Math.max(1, r - l);
            levels[i] = v; energy += v * v;
          }
          if (energy < 0.001 * size) continue;
          count++;
          for (let lag = 10; lag < Math.min(bars.length, size); lag++) {
            let c = 0;
            for (let i = lag; i < size; i++) c += levels[i] * levels[i - lag];
            bars[lag] += c / energy;
          }
        }
        if (count < 3) return null;
        let top = 0, index = 0, runner = 0;
        for (let i = 84; i <= 174; i++) {
          let value = 0;
          for (let lag = 1800 / i; lag < 17 * 1800 / i; lag *= 2) {
            const l = Math.floor(lag);
            value += bars[l] + (lag - l) * (bars[l + 1] - bars[l]);
          }
          patternRanks[i] = value / count;
          if (i >= 85 && i <= 173 && patternRanks[i] > top) { top = patternRanks[i]; index = i; }
        }
        if (top < 0.38) return null;
        for (let i = 85; i <= 173; i++) if (Math.abs(index - i) > 5) runner = Math.max(runner, patternRanks[i]);
        if (top - runner < 0.105) return null;
        return { index, offset: fractionalPeak(patternRanks[index - 1], top, patternRanks[index + 1]), top, gap: top - runner };
      }
      function evidence(now) {
        if (now - lastEvidence < 420) return witness;
        lastEvidence = now; witness = null;
        const size = Math.min(N, n), first = n - size;
        if (size < 118) return null;
        peaks.fill(0); accent.fill(0);
        let used = 0, totalEnergy = 0;
        for (const s of attacks) {
          let mean = 0, sq = 0;
          for (let k = 0; k < size; k++) { const x = buf[k] = s[(first + k) % N]; mean += x; sq += x * x; }
          mean /= size;
          const dev = Math.sqrt(Math.max(0, sq / size - mean * mean));
          if (dev < 0.000045) continue;
          let energy = 0;
          for (let k = 0; k < size; k++) {
            const x = buf[k] = Math.min(3.8, Math.max(-2.4, (buf[k] - mean) / dev));
            accent[k] += x; energy += x * x;
          }
          if (energy < 1) continue;
          accumulate(buf, size, 1, energy); used++; totalEnergy += energy;
        }
        if (!used) return null;
        let energy = 0;
        for (let k = 0; k < size; k++) energy += accent[k] * accent[k];
        if (energy < 1) return null;
        accumulate(accent, size, used * 0.39, energy);
        for (let i = 0; i < peaks.length; i++) peaks[i] /= used * 1.39;
        let top = 0, index = 0, runner = 0;
        for (let i = 85; i <= 173; i++) {
          const s = ranks[i] = rank(i);
          if (s > top) { top = s; index = i; }
        }
        for (let i = 85; i <= 173; i++) if (Math.abs(i - index) > 5) runner = Math.max(runner, ranks[i]);
        let bpm = index + fractionalPeak(rank(index - 1), top, rank(index + 1));
        let repeat = null;
        if (top < 10 && top < 1.5 * runner && used >= 3 && energy / (totalEnergy * used) < 0.77) {
          const test = pattern(first, size);
          if (test && ranks[test.index] >= Math.max(2.3, 0.53 * top)) {
            repeat = test; bpm = test.index + test.offset;
          }
        }
        const p = 60000 / bpm;
        let best = -Infinity, phase = 0;
        fold.fill(0);
        for (let k = 0; k < size; k++) {
          const t = (size - k - 1) * hop / p, u = (t - Math.floor(t)) * 24, h = Math.floor(u);
          const val = Math.max(0, accent[k]);
          fold[h] += val * (1 - u + h); fold[(h + 1) % 24] += val * (u - h);
        }
        for (let k = 0; k < 24; k++) {
          const value = fold[k] + 0.79 * (fold[(k + 23) % 24] + fold[(k + 1) % 24]) + 0.37 * (fold[(k + 22) % 24] + fold[(k + 2) % 24]) + 0.26 * fold[(k + 12) % 24];
          if (value > best) { phase = k / 24; best = value; }
        }
        let cross = 0, tailEnergy = 0;
        for (const mult of [1, 2, 4]) {
          let ar = 0, ai = 0, br = 0, bi = 0;
          const w = 2 * Math.PI * hop * mult / p;
          for (let k = 0; k < size; k++) {
            const a = accent[k], r = a * Math.cos(k * w), v = a * Math.sin(k * w);
            if (k < size - 88) { ar += r; ai += v; }
            else { br += r; bi += v; if (mult === 1) tailEnergy += a * a; }
          }
          cross += (ar * br + ai * bi) / Math.max(0.001, Math.hypot(ar, ai));
        }
        const fresh = cross / Math.sqrt(tailEnergy + 0.0001);
        witness = {
          repeat, fresh, p, root: next - hop - phase * p,
          coherence: energy / (totalEnergy * used),
          partials: [1, 2, 3, 4].map(k => bin(k * bpm)),
          score: top, ratio: top / Math.max(0.01, runner), used, size,
          support: period => rank(Math.max(85, Math.min(173, 60000 / period * (period > 60000 / 86 ? 2 : period < 60000 / 172 ? 0.5 : 1))))
        };
        return witness;
      }
      return { reset, push, read, estimate, matches, trim, pulse, supports, evidence, articulated };
    })();

    const Tempo = (() => {
      const last = new Float32Array(64), avg = new Float32Array(5), riseBands = new Float32Array(5);
      const ranges = [0, 2, 6, 14, 30, 64], weight = [1.32, 1.13, 0.89, 0.73, 0.58], events = [];
      const energyBands = new Float32Array(5), fast = new Float32Array(5), base = new Float32Array(5);
      const bandAttack = new Float32Array(5), bandLevel = new Float32Array(5);
      const capacity = 512, mask = capacity - 1;
      const stamp = new Float64Array(capacity), kick = new Float32Array(capacity);
      const front = new Float32Array(9), back = new Float32Array(9);
      let cursor, verified, opposed, strongFit, weakSince, parityAt;
      let colourAge, epoch = 0, reason = '', flatTime;
      let previous, previous2, mean, deviation, peak, lastSample, lastSound, lastFit;
      let locked, pending, zero, period, confirmed, start, quality, ordinal, firstPeriod, barOrigin;
      let batchAt, batchSize, stepMs, backlog, inputTime, approved, seedBeat, trialBeats;
      let freshAt, freshGap, mixedAt, sparse, sampleStep;
      let recoveryEnd, sparseUntil, gridId = 0;
      let phaseLead, slide, slideAt, slideSpan = 0.65;
      let lastResampleAt = -Infinity, resampleCount = 0, lastResample = null;
      const priorBins = new Float64Array(64), priorDiff = new Float64Array(64);
      function reset() {
        Meter.reset();
        recoveryEnd = sparseUntil = -Infinity;
        phaseLead = slide = slideAt = 0; slideSpan = 0.65;
        lastResampleAt = -Infinity; resampleCount = 0; lastResample = null;
        last.fill(0); avg.fill(0.001); events.length = 0;
        fast.fill(0); base.fill(0); colourAge = flatTime = 0;
        cursor = opposed = strongFit = 0; weakSince = Infinity; verified = false; parityAt = -Infinity;
        previous = previous2 = null; mean = 0.055; deviation = 0.05; peak = 0.16;
        lastSample = lastSound = lastFit = confirmed = -Infinity;
        locked = false; pending = null; zero = period = start = quality = ordinal = firstPeriod = 0; barOrigin = null;
        batchAt = inputTime = freshAt = -Infinity; batchSize = 0; stepMs = 1000 / 30; backlog = freshGap = 0;
        sampleStep = 1000 / 30; approved = sparse = false; mixedAt = -Infinity; seedBeat = trialBeats = 0;
        priorBins.fill(0); priorDiff.fill(0);
      }
      reset();
      function restart(why) { reset(); epoch++; reason = why; }
      function kickSide(rootTime, p, now) {
        front.fill(0); back.fill(0);
        const end = rootTime + Math.floor((now - rootTime - p * 0.65) / p) * p;
        for (let i = cursor - 1; i >= Math.max(0, cursor - capacity); i--) {
          const j = i & mask, x = (end - stamp[j]) / p;
          if (x > 8.2) break;
          const slot = Math.ceil(x - 0.2);
          if (slot < 0 || slot > 8) continue;
          const u = slot - x;
          if (u >= -0.11 && u <= 0.16) front[slot] = Math.max(front[slot], kick[j]);
          if (u >= 0.39 && u <= 0.66) back[slot] = Math.max(back[slot], kick[j]);
        }
        let n = 0, diff = 0, vote = 0;
        for (let i = 0; i < 9; i++) {
          const a = front[i], b = back[i];
          if (Math.max(a, b) < 0.014) continue;
          const q = (a - b) / (a + b);
          diff += q; vote += q > 0.06 ? 1 : q < -0.06 ? -1 : 0; n++;
        }
        return n >= 4 && Math.abs(vote) >= n * 0.52 && Math.abs(diff) > n * 0.145 ? Math.sign(diff) : 0;
      }
      function changed(dt, now) {
        let total = 0;
        for (let j = 0; j < 5; j++) total += energyBands[j];
        if (total < 0.0006) { colourAge = 0; return false; }
        const a = 1 - Math.exp(-dt / 220), b = 1 - Math.exp(-dt / 3250);
        let distance = 0, mass = 0, power = 0;
        for (let j = 0; j < 5; j++) {
          const x = energyBands[j] / Math.sqrt(total);
          fast[j] += a * (x - fast[j]); base[j] += b * (x - base[j]);
          mass += base[j]; power += fast[j]; distance += Math.sqrt(fast[j] * base[j]);
        }
        const likeness = distance / Math.sqrt(Math.max(0.000001, mass * power));
        const focused = Math.max(fast[0], fast[1], fast[2], fast[3], fast[4]) > 0.76 * power;
        colourAge = likeness < (focused ? 0.82 : 0.71) ? colourAge + dt : Math.max(0, colourAge - 2 * dt);
        return locked && now - start > 750 && colourAge > 410;
      }
      function equivalent(a, b) {
        const r = a / b;
        return Math.min(Math.abs(r - 1), Math.abs(r / 2 - 1), Math.abs(r * 2 - 1));
      }
      function strongBand(e) {
        if (!e || e.used < 2 || e.coherence < 0.16 || e.coherence > 0.82 && e.score < 15) return false;
        const [a, b, c, d] = e.partials;
        if (d > 10 * (a + b + c)) return false;
        return e.repeat && e.fresh > -0.18 || e.score > 6.8 && (e.ratio > 1.4 || e.score > 10 || e.size > 380 && e.ratio > 1.15 && e.fresh > 0.9);
      }
      function repeating(now) {
        if (!locked || now - lastSound >= 220) return false;
        const e = Meter.evidence(now);
        return e && e.repeat && equivalent(e.p, period) < 0.022 && e.fresh > -0.25;
      }
      function held(now) {
        if (!locked || !approved || now - lastSound >= 220 || now - start < 1700) return false;
        const e = Meter.evidence(now);
        return e && e.score > 5.4 && equivalent(e.p, period) < 0.028 && now - confirmed < period * 7 && e.fresh > -0.12;
      }
      function steady(now) { return locked && approved && now - start > 12000 && now - lastSound < 240; }
      function patience(now) {
        if (!steady(now)) return 3.25;
        return now - start > 24000 && now - freshAt < 240 ? 10 : 8;
      }
      function grace(now) {
        if (!steady(now)) return false;
        const hits = events.slice(-8);
        if (hits.length < 6 || now - hits.at(-1).t > period * 1.6) return false;
        let aligned = 0;
        for (const e of hits) {
          const x = (e.t - zero) * 4 / period;
          if (Math.abs(x - Math.round(x)) < 0.235) aligned++;
        }
        return aligned >= 6;
      }
      function regrid(now) {
        const n = events.length;
        if (!locked || now - start < 900 || n < 5) return;
        const a = events[n - 4], b = events[n - 3], c = events[n - 2], d = events[n - 1];
        const p = (d.t - a.t) / 3, ratio = p / period;
        if (p < 317 || p > 1150 || Math.abs(ratio - 1) < 0.068) return;
        if (Math.abs(b.t - a.t - p) > 38 || Math.abs(c.t - a.t - 2 * p) > 38) return;
        if (Math.min(a.power, b.power, c.power, d.power) < 0.25 * Math.max(a.power, b.power, c.power, d.power)) return;
        const distance = t => Math.abs((t - zero) / period - Math.round((t - zero) / period));
        if ([a, b, c, d].filter(e => distance(e.t) > 0.16).length < 2) return;
        if (Math.abs(2 * ratio - 1) < 0.06 || Math.abs(ratio - 2) < 0.09) return;
        if (now - confirmed < period * 1.15 && Math.abs(a.t - events[n - 5].t - p) > 44) return;
        if (approved && Math.abs(ratio - 0.75) < 0.035 && Meter.matches(period) > 0.12 &&
          Meter.supports(now, period, zero) && Meter.pulse(now, period, zero)?.recent > 2.4) return;
        if (held(now) || steady(now) || repeating(now)) {
          if (n < 7 || events.slice(-7, -4).some((e, i) => Math.abs(a.t - e.t - (3 - i) * p) > 54)) return;
        }
        if (approved && locked) {
          const support = Meter.matches(p, 1.25);
          const curFit = Meter.matches(period, 1.25) ?? 0;
          const isHarmonic = Math.abs(p / (period * 2) - 1) < 0.045 || Math.abs(p / (period * 0.5) - 1) < 0.045;
          if (support !== null && support >= 0.30 && (support >= curFit + 0.10 || curFit < 0.25) && !isHarmonic) {
            applySeamlessSwitch(
              now,
              { p, root: d.t, q: Math.min(0.94, 0.78 + Math.max(0, support) * 0.16) },
              support,
              curFit,
              'regrid_seamless'
            );
            return;
          }
        }
        const lead = events.slice(-4);
        Meter.reset(); events.length = 0; events.push(...lead); cursor = opposed = 0; verified = false;
        locked = false; pending = null; quality = 0; confirmed = lastFit = -Infinity;
        reason = 'rhythm'; epoch++;
      }
      function release(now) {
        recoveryEnd = -Infinity;
        locked = false; pending = null; quality = strongFit = 0; weakSince = Infinity;
        while (events.length && events[0].t < now - 1650) events.shift();
        Meter.trim(); cursor = opposed = 0; verified = false;
      }
      function estimate(now, unbiased = false) {
        const a = unbiased
          ? events.filter(e => e.t >= now - 6000).map(e => ({ t: e.t, power: e.power, w: 0 }))
          : events;
        if (!unbiased) {
          while (a.length && a[0].t < now - 7200) a.shift();
        }
        const n = a.length;
        if (n < 4 || deviation < mean * (locked && !unbiased ? 0.36 : 0.50)) return null;
        let total = 0;
        const levels = a.map(e => e.power).sort((x, y) => x - y);
        const ceiling = levels[Math.floor((n - 1) * 0.75)] * 1.58;
        for (const e of a) { e.w = Math.min(e.power, ceiling) * Math.exp((e.t - now) / 5300); total += e.w; }
        const anchors = a.slice(-18).sort((x, y) => y.w - x.w).slice(0, 7);
        if (locked && !unbiased) anchors.push({ t: zero });
        let best = 0, rootTime = 0, p = 0;
        const span = a[n - 1].t - a[0].t;
        for (let bpm = 54; bpm <= 186; bpm++) {
          const step = 60000 / bpm, slots = 1 + span / step;
          if (slots < 3.7) continue;
          const prior = 1 - 0.075 * Math.abs(Math.log2(bpm / 118));
          const keep = locked && !unbiased && now - confirmed < 1280 && Math.abs(step / period - 1) < 0.038 ? 1.042 : 1;
          for (const anchor of anchors) {
            let sum = 0, side = 0, odd = 0, matched = 0;
            for (let i = 0; i < n; i++) {
              const e = a[i], d = (e.t - anchor.t) / step;
              const dist = Math.abs(d - Math.round(d));
              if (dist < 0.145) { sum += e.w * (1 - 33 * dist * dist); if (Math.round(d) % 2) odd += e.w; matched++; }
              else if (dist > 0.395) side += e.w * (1 - (0.5 - dist) * 8);
            }
            if (matched < 4) continue;
            const delta = (anchor.t - zero) / step;
            const phaseFit = keep > 1 && Math.abs(delta - Math.round(delta)) > 0.20 ? 0.67 : 1;
            const pair = step < 600 && Math.min(odd, sum - odd) < sum * 0.38 ? 0.62 : 1;
            const score = pair * (sum + side * 0.15) / Math.pow(slots, 0.61) * prior * keep * phaseFit;
            if (score > best) { best = score; rootTime = anchor.t; p = step; }
          }
        }
        if (!p) return null;
        for (let pass = 0; pass < 2; pass++) {
          let w = 0, x = 0, y = 0, xx = 0, xy = 0;
          for (const e of a) {
            const k = Math.round((e.t - rootTime) / p), d = Math.abs(e.t - rootTime - k * p) / p;
            const use = e.w * Math.max(0, 1 - (d / 0.158) ** 2);
            w += use; x += use * k; y += use * e.t; xx += use * k * k; xy += use * k * e.t;
          }
          const den = w * xx - x * x;
          if (den < 1e-6) return null;
          p = (w * xy - x * y) / den; rootTime = (y - p * x) / w;
        }
        let count = 0, coherent = 0, hit = 0, error = 0, first = Infinity, latest = -Infinity, prev = -Infinity;
        for (const e of a) {
          const k = Math.round((e.t - rootTime) / p), d = Math.abs(e.t - rootTime - k * p);
          if (d <= Math.min(60, p * 0.115) || Math.abs(d - p / 2) <= Math.min(48, p * 0.102)) coherent += e.w;
          if (d > Math.min(65, p * 0.124) || prev === k) continue;
          first = Math.min(first, k); latest = k; prev = k; count++;
          hit += e.w; error += d * d * e.w;
        }
        const density = count / (latest - first + 1), precision = hit / total, rms = Math.sqrt(error / Math.max(hit, 0.001));
        const strong = density >= 0.73 && precision >= 0.42 || density >= 0.89 && precision >= 0.33 && count >= 7;
        const cohMin = unbiased ? 0.72 : (locked ? 0.62 : 0.76);
        if (coherent / total < cohMin || !strong || count < 4) return null;
        if (!locked && p < 455 && count < 7) return null;
        if (rms > 24 && precision < 0.56 && density < 0.88) return null;
        if (!locked && rms > 18 && density < 0.90) return null;
        if (p < 315 || p > 1150 || now - rootTime - latest * p > 1.7 * p || rms > Math.min(34, p * 0.072)) return null;
        return { p, root: rootTime + latest * p, q: Math.min(1, (density * 0.56 + precision * 0.66) * (1 - rms / p)) };
      }
      function confirm(rootTime, now) {
        confirmed = Math.max(confirmed, rootTime);
        if (!approved && rootTime - seedBeat >= period * trialBeats && now - rootTime < period * 1.25) {
          const evidence = Meter.evidence(now);
          if (!evidence || evidence.coherence > 0.76 && evidence.score < 17) {
            const fresh = Meter.matches(period, 0.9);
            if (fresh !== null && fresh < 0.28) return;
          }
          approved = true;
          if (!Number.isFinite(lastResampleAt)) lastResampleAt = now;
        }
      }
      function recentBar(now) {
        const tolerance = Math.min(36, period * 0.084);
        let i = events.length - 1;
        if (i < 3 || now - events[i].t > period) return false;
        const end = zero + Math.floor((events[i].t - zero + tolerance) / period) * period;
        if (now - end > period * 1.12) return false;
        let min = Infinity, max = 0;
        for (let k = 0; k < 4; k++) {
          const target = end - k * period;
          while (i >= 0 && events[i].t > target + tolerance) i--;
          if (i < 0 || events[i].t < target - tolerance) return false;
          min = Math.min(min, events[i].power); max = Math.max(max, events[i--].power);
        }
        return min > max * 0.18;
      }
      function kickTrain(now, windowMs, need = 5) {
        let max = 0;
        const first = Math.max(0, cursor - capacity);
        for (let i = cursor - 1; i >= first && stamp[i & mask] > now - windowMs; i--) max = Math.max(max, kick[i & mask]);
        if (max < 0.012) return null;
        const times = [];
        for (let i = cursor - 2; i > first && times.length < need; i--) {
          const t = stamp[i & mask], x = kick[i & mask];
          if (now - t > windowMs + 300) break;
          if (x < max * 0.45 || x <= kick[(i - 1) & mask] || x < kick[(i + 1) & mask]) continue;
          if (times.length && times.at(-1) - t < 190) continue;
          times.push(t);
        }
        if (times.length < need) return null;
        const p = (times[0] - times[need - 1]) / (need - 1);
        if (p < 284 || p > 1040 || now - times[0] > p * 1.16) return null;
        const tolerance = need < 5 ? 34 : Math.min(56, 24 + freshGap * 0.58);
        for (let i = 1; i < need - 1; i++) if (Math.abs(times[0] - i * p - times[i]) > tolerance) return null;
        return { root: times[0], p, q: 0.88 };
      }
      function newKick(now, fit) {
        if (!approved || now - start < 4000 || fit === null || fit > 0.46 || now - lastSound > 170) return null;
        const overlap = fit > 0.26;
        const hit = overlap ? kickTrain(now, 5200, 7) : kickTrain(now, 3500);
        if (!hit || hit.p < 320 || hit.p > 855 || equivalent(hit.p, period) < 0.065 || now - hit.root > hit.p * 0.87) return null;
        const support = Meter.matches(hit.p, 1.25);
        if (support === null || support < 0.40 || support - fit < 0.32) return null;
        if (overlap) {
          if (support < 0.72 || support - fit < 0.40) return null;
          const e = Meter.evidence(now);
          if (e && e.fresh > 1.3 && equivalent(e.p, period) < 0.02) return null;
        }
        return hit;
      }
      function swingBass(now, e) {
        if (!e || e.score < 7 || e.size < 133) return null;
        const k = kickTrain(now, 4950);
        if (!k || k.p < 690) return null;
        if (k.p > 919 && equivalent(k.p, e.p) < 0.035 && Meter.matches(k.p) > 0.55) return k;
        if (Math.abs(k.p / e.p - 1.5) > 0.05) return null;
        const fit = Meter.matches(k.p, 1.1);
        if (fit === null || fit < 0.49 || fit - Meter.matches(e.p, 1.1) < 0.12) return null;
        return k;
      }
      const peakAt = new Float64Array(9), peakPower = new Float32Array(9);
      function localPhase(now) {
        if (now - lastSound > 170 || now - parityAt < period * 4.5) return 0;
        const end = zero + Math.floor((now - zero + period * 0.16) / period) * period;
        peakPower.fill(0);
        let top = 0;
        for (let i = cursor - 2; i > Math.max(0, cursor - capacity); i--) {
          const j = i & mask, age = end - stamp[j], slot = Math.round(age / period);
          if (slot > 8 || age > 4800) break;
          if (slot < 0 || kick[j] <= peakPower[slot] || kick[j] <= kick[(i - 1) & mask] || kick[j] < kick[(i + 1) & mask]) continue;
          const offset = slot * period - age;
          if (Math.abs(offset) > period * 0.17) continue;
          peakPower[slot] = kick[j]; peakAt[slot] = offset;
          top = Math.max(top, kick[j]);
        }
        if (top < 0.012 || Math.max(peakPower[0], peakPower[1]) < top * 0.24) return 0;
        let w = 0, sum = 0, sq = 0, n = 0;
        for (let k = 0; k < 9; k++) {
          if (peakPower[k] < top * 0.24) continue;
          const a = Math.sqrt(peakPower[k] / top) / (1 + k * 0.32), v = peakAt[k] / period;
          w += a; sum += a * v; sq += a * v * v; n++;
        }
        const lag = sum / w;
        if (n < 4 || sq / w - lag * lag > 0.056 ** 2) return 0;
        return Math.max(-0.065, Math.min(0.065, -lag * 0.76));
      }
      function positionAt(now) {
        const u = Math.max(0, Math.min(1, (now - parityAt) / (period * 4.5)));
        const t = (now + Math.min(26, sampleStep * 0.5) - zero) / period + 0.5 * (1 - u * u * (3 - 2 * u));
        return ordinal + t + phaseLead + slide * Math.max(0, 1 - (now - slideAt) / (period * slideSpan)) ** 2;
      }
      function applySeamlessSwitch(now, cand, candFit, curFit, source) {
        if (!cand || !Number.isFinite(cand.p) || cand.p < 315 || cand.p > 1150) return false;
        const prevPeriod = period;
        const prevFold = Score.pace(firstPeriod || prevPeriod);
        const prevPos = positionAt(now);
        const prevOrigin = barOrigin ?? 0;
        const prevEff = prevPos / prevFold - prevOrigin;
        const newPeriod = cand.p;
        const newFold = Score.pace(newPeriod);
        let newZero = Number.isFinite(cand.root) ? cand.root : now;
        newZero += Math.round((now - newZero) / newPeriod) * newPeriod;
        period = newPeriod;
        firstPeriod = newPeriod;
        zero = newZero;
        phaseLead = 0;
        parityAt = -Infinity;
        const tNew = (now + Math.min(26, sampleStep * 0.5) - zero) / period;
        const targetRaw = (prevEff + prevOrigin) * newFold;
        ordinal = Math.round(targetRaw - tNew);
        slideSpan = 1.1;
        slideAt = now;
        slide = clamp(targetRaw - (ordinal + tNew), -0.48, 0.48);
        confirmed = now;
        quality = Math.max(0.75, Math.min(1, cand.q || 0.85));
        strongFit = Math.max(Number.isFinite(candFit) ? candFit : 0, 0.45);
        weakSince = Infinity;
        pending = null;
        verified = false;
        opposed = 0;
        lastResampleAt = now;
        resampleCount++;
        lastResample = {
          at: now,
          source,
          fromBpm: 60000 / prevPeriod,
          toBpm: 60000 / period,
          confidence: cand.q || 0,
          fit: Number.isFinite(candFit) ? candFit : 0,
          prevFit: Number.isFinite(curFit) ? curFit : 0,
        };
        if (onResample) {
          try { onResample({ ...lastResample }); } catch {}
        }
        return true;
      }
      function probeResample(now, force = false, source = 'periodic_10s') {
        if (!locked || !approved || sparse || now - lastSound >= 240) return false;
        if (!force) {
          if (now - lastResampleAt < resampleIntervalMs) return false;
          lastResampleAt = now;
        }
        if (!Meter.articulated() || deviation < mean * 0.34) return false;
        const rawCands = [
          Meter.estimate(0, 0, 180),
          Meter.estimate(0, 0, 260),
          estimate(now, true),
        ];
        const validCands = rawCands.filter(c => c && Number.isFinite(c.p) && c.p >= 315 && c.p <= 1150 && !c.weak && c.q >= 0.72);
        if (!validCands.length) return false;
        const curFitRaw = Meter.matches(period, 1.4);
        const curFit = curFitRaw === null ? 0 : curFitRaw;
        let bestCand = null, bestFit = null, bestRank = -Infinity;
        for (const c of validCands) {
          const cf = Meter.matches(c.p, 1.4);
          const fitScore = cf === null ? 0 : Math.max(0, cf);
          const rankVal = c.q + fitScore * 0.5;
          if (rankVal > bestRank) {
            bestRank = rankVal;
            bestCand = c;
            bestFit = cf;
          }
        }
        if (!bestCand) return false;
        const relDiff = Math.abs(bestCand.p / period - 1);
        if (relDiff < 0.025) {
          if (bestFit !== null && bestFit >= curFit) {
            period += (bestCand.p - period) * 0.25;
          }
          return false;
        }
        const isHarmonicFlip = Math.abs(bestCand.p / (period * 2) - 1) < 0.045 || Math.abs(bestCand.p / (period * 0.5) - 1) < 0.045;
        if (isHarmonicFlip && !(bestFit !== null && bestFit >= 0.55 && bestFit > curFit + 0.28)) {
          return false;
        }
        if (bestCand.q < 0.74 || bestFit === null || bestFit < 0.42) return false;
        if (!((bestFit >= curFit + 0.14) || (curFit < 0.22 && bestFit >= 0.48))) return false;
        let agreeCount = 0;
        for (const c of validCands) {
          if (Math.abs(c.p / bestCand.p - 1) < 0.04) agreeCount++;
        }
        const e = Meter.evidence(now);
        const eSupports = Boolean(e && equivalent(e.p, bestCand.p) < 0.035 && e.score >= 6.0);
        const strongPeriodic = bestFit >= 0.62 && bestCand.q >= 0.80;
        const collapsedOld = curFit < 0.15 && bestFit >= 0.55 && bestCand.q >= 0.90;
        if (!(agreeCount >= 2 || eSupports || strongPeriodic || collapsedOld)) return false;
        return applySeamlessSwitch(now, bestCand, bestFit, curFit, source);
      }
      function check(now) {
        const tracking = locked && approved, id = gridId, before = tracking ? positionAt(now) : 0;
        const prevResampleCount = resampleCount;
        fitClock(now);
        if (resampleCount !== prevResampleCount) return;
        if (locked && approved && probeResample(now)) return;
        if (slideSpan > 0.65 && now - slideAt < period * slideSpan) return;
        if (!tracking || !locked || gridId !== id) { phaseLead = slide = 0; slideSpan = 0.65; return; }
        slideSpan = 0.65;
        phaseLead = localPhase(now); slide = 0; slideAt = now;
        slide = Math.max(-0.16, Math.min(0.16, before - positionAt(now)));
      }
      function fitClock(now) {
        if (locked) {
          const fit = Meter.matches(period);
          const turn = newKick(now, fit);
          if (turn) {
            const support = Meter.matches(turn.p, 1.25);
            const isHarmonicTurn = Math.abs(turn.p / (period * 2) - 1) < 0.045 || Math.abs(turn.p / (period * 0.5) - 1) < 0.045;
            if (approved && support !== null && support >= 0.55 && !isHarmonicTurn) {
              applySeamlessSwitch(now, turn, support, fit ?? 0, 'kick_turn');
              lastFit = now; return;
            }
            release(now); reason = 'rhythm'; epoch++;
            pending = { ...turn, n: 1 };
            period = 0; lastFit = now; return;
          }
          if (fit !== null) {
            strongFit = Math.max(fit, strongFit * Math.exp((lastFit - now) / 5200));
            if (approved && fit > (steady(now) ? 0.28 : 0.39) && now - confirmed > period * 1.3 && now - lastSound < 210) {
              confirmed = now - period * 0.65;
            }
            if (sampleStep > 50 && steady(now) && now - confirmed > period * 2 && fit > 0.09 &&
              Meter.matches(2 * period, 2.8) > 0.34 && Meter.matches(period, 2.8) > 0.14) {
              confirmed = now - period * 1.5;
            }
            if (strongFit > 0.31 && fit < Math.min(0.15, strongFit * 0.22)) {
              weakSince = Math.min(weakSince, now);
              if (now - weakSince > (steady(now) ? 1850 : 550)) {
                if (approved && (held(now) || grace(now) || recentBar(now) || Meter.supports(now, period, zero))) weakSince = now;
                else if (now >= recoveryEnd) {
                  if (approved && probeResample(now, true, 'drift_resample')) { lastFit = now; return; }
                  release(now); reason = 'drift'; epoch++;
                }
              }
            } else weakSince = Infinity;
          }
        }
        lastFit = now;
        const quiet = !locked && (peak < 0.23 || deviation < mean * 0.325);
        const primary = quiet ? null : estimate(now);
        const stable = locked && Math.abs((primary?.p || 0) / period - 1) < 0.052;
        const secondary = stable || quiet ? null : Meter.read(now, locked ? period : 0, zero);
        let best = secondary && (!primary || locked && Math.abs(secondary.p / period - 1) < 0.036) ? secondary : primary;
        const competing = !locked && pending?.subdivision && best && best.q < 0.74 && Math.abs(best.p / pending.p - 0.75) < 0.035;
        if (!best || competing || locked && !stable && now - confirmed > period * 1.05) {
          const pair = Meter.pulse(now, locked ? period : 0, zero);
          if (pair && (!locked || Math.abs(pair.p / period - 1) < 0.031) &&
            (!competing || pair.q > 0.78 && Math.abs(pair.p / pending.p - 1) < 0.018)) best = pair;
        }
        const e = Meter.evidence(now);
        const learning = (!locked || !approved) && best && best.p < 690 && freshGap > 43 && e && e.used >= 3 && e.coherence < 0.76;
        const conflict32 = learning && e.score > 5.9 && e.fresh > 1 && Math.abs(e.p / best.p * (e.p > best.p ? 0.5 : 1) - 2 / 3) < 0.025;
        const nearLimit = learning && sampleStep > 48 && Math.abs(best.p / sampleStep - 8) < 0.75;
        if (!locked && nearLimit && e.size < 318 && equivalent(e.p, best.p) < 0.03 && e.partials[2] > 1.25 * e.partials[1] &&
          e.partials[2] > 4 * e.partials[0] && e.support(2 * best.p / 3) > e.score * 0.62) {
          pending = null; return;
        }
        const dotted = conflict32 && (!locked && (e.repeat || e.support(best.p) < e.score * 0.84) || nearLimit && e.score > 9 && e.size >= 200);
        const clear = strongBand(e);
        if (sampleStep > 50 && steady(now) && now - confirmed > period * 4 && e?.score > 8 && e.fresh > 0 &&
          e.support(period) > Math.max(6, e.score * 0.62) && Meter.matches(2 * period, 2.5) > 0.17 &&
          Meter.matches(4 * period, 2.5) > 0.17) confirmed = now - period * 3;
        if (!locked && best && freshGap > 43 && best.p > 420 && best.p < 690 &&
          (!e || e.size < 213 && (conflict32 && !dotted || !e.repeat && e.ratio < 1.27 && e.score < 16))) {
          pending = null; return;
        }
        if (!locked && conflict32 && !clear && e.size < 168) { pending = null; return; }
        if ((clear || dotted) && now - lastSound < 230) {
          const conflict = dotted || best && equivalent(best.p, e.p) > 0.05 && (e.repeat || e.support(best.p) < e.score * 0.72);
          const fallback = !locked && (!best || conflict) && (e.size >= 168 || e.score >= 9 && e.ratio >= 1.45);
          if (fallback || locked && !approved && equivalent(period, e.p) < 0.025 && (!best || conflict)) {
            best = { p: e.p, root: e.root, q: 0.86, weak: true, band: true };
          } else if (conflict && (!locked || held(now))) best = null;
        }
        if (!locked || period > 690) {
          const bass = swingBass(now, e);
          if (bass && (!locked || equivalent(bass.p, period) < 0.025)) best = bass;
        }
        const stablePattern = e?.repeat?.top > 0.5 && e.fresh > 0.7;
        if (approved && locked && e && (e.score > 5.35 && e.fresh > 0.45 || e.repeat && e.fresh > -0.18) &&
          equivalent(e.p, period) < (stablePattern ? 0.035 : 0.02) && now - confirmed > period * 1.3 && now - lastSound < 210) {
          confirmed = now - period * 0.7;
          if (!best || equivalent(best.p, period) > 0.04) {
            const k = Math.round((now - zero) / period);
            ordinal += k; zero += k * period;
            period += 0.08 * (e.p * Math.round(2 * period / e.p) / 2 - period);
          }
        }
        if (!best && quiet) pending = null;
        if (!best) return;
        let side = 0;
        if (!locked) {
          side = kickSide(best.root, best.p, now);
          if (side < 0) {
            const t = best.root + best.p / 2;
            best = { ...best, root: t <= now ? t : t - best.p };
          }
        } else if (!verified) {
          side = kickSide(zero, period, now);
          if (side > 0) verified = true;
          opposed = side < 0 ? opposed + 1 : 0;
          if (opposed >= 4) {
            zero += period / 2;
            if (approved) parityAt = now;
            verified = true; opposed = 0;
          }
        }
        if (locked) {
          const r = best.p / period;
          if (Math.abs(r * 0.5 - 1) < 0.034) best = { ...best, p: best.p * 0.5 };
          else if (Math.abs(r * 2 - 1) < 0.034) best = { ...best, p: best.p * 2 };
        }
        if (locked && best.band && equivalent(best.p, period) < 0.021 && now - start > 900 && e.fresh > 0.38) {
          confirm(best.root, now); pending = null; return;
        }
        if (locked && Math.abs(best.p / period - 1) < 0.062) {
          if (approved && e?.score > 12 && e.fresh > 1 && equivalent(e.p, period) < 0.018 && equivalent(e.p, best.p) > 0.012) {
            const pulseVal = e.p * Math.round(2 * period / e.p) * 0.5;
            const strength = Meter.matches(pulseVal, 1.6);
            if (strength > 0.34 && strength > Meter.matches(best.p, 1.6) + 0.18) {
              const k = Math.round((now - zero) / period);
              ordinal += k; zero += k * period; period += (pulseVal - period) * 0.16;
              confirm(now - period * 0.65, now); pending = null; return;
            }
          }
          const k = Math.round((best.root - zero) / period), predicted = zero + k * period;
          const delta = best.root - predicted;
          if (Math.abs(delta) > period * 0.392 && Math.abs(best.p - period) < period * 0.019) {
            ordinal += k; zero = predicted; period += (best.p - period) * 0.08; confirm(best.root, now); pending = null;
            return;
          }
          if (Math.abs(delta) < period * 0.2) {
            ordinal += k; zero = predicted + delta * 0.34; period += (best.p - period) * 0.3;
            quality += 0.22 * (best.q - quality); confirm(best.root, now); pending = null;
            return;
          }
        }
        if (!locked && pending && e && e.score > 12 && equivalent(best.p, pending.p) < 0.025 &&
          equivalent(best.p, e.p) < 0.03 && Meter.matches(best.p) > 0.4) {
          const r = best.p / pending.p;
          const p = best.p * (r > 1.5 ? 0.5 : r < 0.75 ? 2 : 1);
          let rootTime = best.root;
          const d = (rootTime - pending.root) / p;
          if (Math.abs(d - Math.round(d)) > 0.41) rootTime -= p * 0.5;
          best = { ...best, p, root: rootTime };
        }
        if (!pending || now - pending.root > 3.2 * pending.p || Math.abs(best.p / pending.p - 1) > 0.043 ||
          Math.abs((best.root - pending.root) / best.p - Math.round((best.root - pending.root) / best.p)) > 0.15) {
          pending = { ...best, n: 1 }; return;
        }
        if (best.root - pending.root < 0.55 * best.p) return;
        pending.n++; pending.root = best.root;
        const noisy = !secondary && events.length > 8 && deviation < mean * 0.74;
        if (pending.n < (locked ? 5 : noisy ? 4 : best.weak || best.subdivision ? 3 : 2)) return;
        if (held(now) && equivalent(best.p, period) > 0.045 && pending.n < 7) return;
        const samePulse = locked && approved && e && e.score > 7 && e.fresh > 0 && equivalent(e.p, period) < 0.023 && Math.abs(best.p / period - 1) < 0.035;
        if (steady(now) || samePulse) {
          const ratio = best.p / period;
          if (Math.abs(ratio - 1) < 0.035) {
            const delta = best.root - zero;
            zero += (delta - Math.round(delta / period) * period) * 0.08;
            confirmed = best.root; pending = null; return;
          }
          if (sampleStep > 50 && equivalent(best.p, period) > 0.05 && Meter.matches(period, 2.8) > Meter.matches(best.p, 2.8) + 0.1 &&
            Meter.matches(2 * period, 2.8) > 0.33) return;
          if (freshGap > 53 && equivalent(best.p, period) > 0.05 && Meter.matches(period) > 0.2 && now - confirmed < period * 3) return;
          if ((Math.abs(ratio - 4 / 3) < 0.05 || Math.abs(ratio - 0.75) < 0.05) && pending.n < 9) return;
        }
        if (!locked && !Meter.articulated()) return;
        if (!locked && !e) {
          if (freshGap > 53 && best.p > 420) return;
          const early = Meter.matches(best.p, 0.9);
          if (early === null || early < 0.78) {
            const train = kickTrain(now, 3650, 4);
            if (!train || equivalent(train.p, best.p) > 0.03) return;
          }
        }
        if (!locked && e && e.partials[3] > 10 * (e.partials[0] + e.partials[1] + e.partials[2]) && e.coherence < 0.32) return;
        if (!locked && e && e.coherence > 0.76 && e.score < 17) {
          const recent = Meter.matches(best.p, 2);
          if (recent === null || recent < 0.32 || e.coherence > 0.82 && (recent < 0.78 || e.score < 9)) return;
        }
        if (!locked && e && e.size > 135 && (!clear || equivalent(best.p, e.p) > 0.045)) {
          const evidence = Meter.matches(best.p, 2.4);
          if (evidence !== null && evidence < 0.34 && best.q < 0.76 && e.size > 200 && e.score > 5 && e.fresh > 1 && equivalent(best.p, e.p) > 0.045) return;
          if (evidence !== null && evidence < 0.30 && pending.n < 6) return;
          if (e.size > 235 && e.score < 6.6 && evidence !== null && evidence < 0.32) return;
        }
        period = best.p; zero = confirmed = best.root; quality = best.q;
        seedBeat = confirmed; trialBeats = best.weak || quality < 0.76 ? 1.72 : 0.76;
        approved = quality > 0.95 && events.length >= 5 && !best.weak && confirmed - events[0].t > 3000;
        lastResampleAt = approved ? now : -Infinity;
        ordinal = 0; firstPeriod = period; barOrigin = null; parityAt = -Infinity;
        gridId++; recoveryEnd = -Infinity; slideSpan = 0.65;
        locked = true; pending = null; start = now; verified = side !== 0; opposed = 0;
        strongFit = 0; weakSince = Infinity;
      }
      function threshold() { return locked && approved ? 0.00044 : 0.0009; }
      function seasoned(now) { return locked && approved && now - start > 6500; }
      function canBridge(now) {
        if (!locked || !approved || sparse || barOrigin === null || now < inputTime) return false;
        return now - inputTime <= (seasoned(inputTime) ? 1500 : 900) &&
          lastSample - lastSound < 180 && lastSample - confirmed < period * patience(lastSample) &&
          now - confirmed < period * 10 + 1500;
      }
      function feed(bins, now) {
        if (!bins || bins.length !== 128 || !Number.isFinite(now)) return;
        const gap = now - inputTime, resuming = gap > 335 && canBridge(now), wasSparse = sparse;
        if (resuming) {
          recoveryEnd = Math.min(confirmed + period * 10 + 1500, now + Math.min(1500, period * 3));
          previous = previous2 = pending = null; weakSince = Infinity;
          batchAt = freshAt = -Infinity; batchSize = backlog = 0;
        } else if (gap > (seasoned(now) ? 770 : 460) || gap < 0) reset();
        if (now - inputTime >= 5) {
          const interval = (now - batchAt) / batchSize;
          if (batchSize > 1 && interval > 12 && interval < 75) {
            stepMs = 0.75 * stepMs + 0.25 * interval;
            backlog = Math.min(155, (batchSize - 1) * stepMs);
          } else backlog = 0;
          batchAt = now; batchSize = 1;
        } else {
          batchSize++; backlog = Math.max(0, backlog - stepMs);
        }
        inputTime = now;
        now = Math.max(lastSample, now - backlog);
        const dt = Math.min(115, Math.max(2, now - lastSample)); lastSample = now;
        if (dt > 6 && dt < 90) sampleStep += 0.05 * (dt - sampleStep);
        let flux = 0, loud = 0, bass = 0, thump = 0;
        let norm = 0, other = 0, dot = 0, up = 0, down = 0;
        const decay = 1 - Math.exp(-dt / 750);
        for (let j = 0; j < 5; j++) {
          let rise = 0, energy = 0, power = 0;
          for (let i = ranges[j]; i < ranges[j + 1]; i++) {
            const l = bins[i], r = bins[i + 64];
            const value = Math.min(32, (Number.isFinite(l) && l > 0 ? l : 0) + (Number.isFinite(r) && r > 0 ? r : 0)) * 0.5;
            const change = value - priorBins[i], before = priorDiff[i];
            priorBins[i] = value; priorDiff[i] = change;
            norm += change * change; other += before * before; dot += change * before;
            if (change > 0) up += change; else down -= change;
            const amp = Math.sqrt(value);
            if (i < 6) thump += (i < 2 ? 1.4 : 1) * (0.4 * value + 0.6 * Math.max(0, value - last[i] * last[i]));
            rise += Math.max(0, amp - last[i]); last[i] = amp; energy += amp;
            loud = Math.max(loud, value); power += value;
          }
          const width = ranges[j + 1] - ranges[j];
          energyBands[j] = power / Math.sqrt(width);
          if (j < 2) bass += rise / (j ? 4 : 1);
          avg[j] += (energy / width - avg[j]) * decay;
          const attack = rise / width / (0.022 + avg[j] * 0.92);
          bandAttack[j] = rise / width; bandLevel[j] = energy / width;
          riseBands[j] = Math.log1p(attack * 4);
          flux += weight[j] * Math.min(2.6, attack);
        }
        if (Math.min(up, down) > 0.01 * (up + down)) mixedAt = now;
        const blend = dot > 0 && dot * dot > norm * other * 0.999999 && now - mixedAt < 2250;
        if (!loud || norm > 1e-18 && !blend) {
          if (Number.isFinite(freshAt)) freshGap += 0.19 * (Math.min(220, now - freshAt) - freshGap);
          freshAt = now;
          if (freshGap > 129 && !sparse) {
            sparse = true;
            sparseUntil = approved && locked && barOrigin !== null && now - confirmed < period * (steady(now) ? 6 : 3) && now - lastSound < 330
              ? now + (seasoned(now) ? 4800 : 1800) : -Infinity;
            if (now >= sparseUntil) release(now);
          }
          if (freshGap < 108 && sparse) {
            sparse = false;
            if (locked && now < sparseUntil && now - lastSound < 330) {
              recoveryEnd = now + Math.min(3100, period * 6);
              weakSince = Infinity; flatTime = 0; previous = previous2 = pending = null;
            } else release(now);
          }
        }
        if (sparse) {
          if (locked) {
            if (changed(dt, now)) { restart('colour'); return; }
            if (loud >= threshold()) lastSound = now;
            if (now >= sparseUntil || now - lastSound > 650 || now - freshAt > 420) release(now);
          }
          return;
        }
        if (locked && norm === 0 && now - freshAt > 1500) { reset(); return; }
        if (changed(dt, now)) { restart('colour'); return; }
        stamp[cursor & mask] = now; kick[cursor & mask] = thump; cursor++;
        Meter.push(riseBands, now, bandAttack, bandLevel, resuming || wasSparse && locked);
        if (loud >= threshold()) lastSound = now;
        if (locked && now - confirmed > period * 6 && grace(now)) confirmed = now - period * 3;
        if (locked && (now >= recoveryEnd && now - confirmed > period * Math.max(3.4, patience(now)) || now - lastSound > Math.max(seasoned(now) ? 780 : 640, period * 1.35))) {
          if (now - lastSound < 240 && strongFit > 0.30) { reason = 'drift'; epoch++; }
          release(now);
        }
        if (now - lastSound > 1040) { events.length = 0; pending = previous = previous2 = null; return; }
        const gate = Math.max(0.104, mean + deviation * 0.78, mean * 1.44, peak * 0.14);
        peak = Math.max(flux, peak * Math.exp(-dt / 1600));
        const rate = 1 - Math.exp(-dt / 520);
        deviation += (Math.abs(flux - mean) - deviation) * rate; mean += (flux - mean) * rate;
        flatTime = deviation < mean * 0.40 ? flatTime + dt : Math.max(0, flatTime - dt * 2);
        if (locked && flatTime > 720) {
          if (repeating(now) || held(now) || Meter.matches(period) > 0.14 || approved && Meter.supports(now, period, zero)) flatTime = 260;
          else if (!steady(now) || now - start < 24000 || flatTime > 720 + Math.min(900, period * 2)) { reset(); return; }
        }
        if (events.length > 72) events.splice(0, events.length - 72);
        let fitDelay = 325;
        if (previous && previous.flux > previous.gate && previous.flux >= (previous2?.flux || 0) && previous.flux > flux) {
          const back = events[events.length - 1];
          const hit = { t: previous.t, power: Math.min(5.5, Math.max(0.08, previous.flux)) ** 1.17 * (0.62 + Math.min(3.0, previous.bass * 1.62)) };
          if (!back || hit.t - back.t >= 116) { events.push(hit); regrid(now); }
          else if (hit.power > back.power * 1.13) events[events.length - 1] = hit;
          if (events.length >= 4) fitDelay = 185;
        }
        if (now - lastFit >= fitDelay && !(approved && locked && gap > 125)) check(now);
        previous2 = previous; previous = resuming ? null : { t: now, flux, gate, bass };
      }
      function countIn(now) {
        const foldVal = Score.pace(firstPeriod);
        const toBeat = time => (ordinal + (time - zero) / period) / foldVal;
        const notes = new Map();
        function add(time, powerVal) {
          const x = toBeat(time), n = Math.round(x);
          if (time < now - 8200 || Math.abs(n - x) > 0.17 || powerVal <= 0) return;
          notes.set(n, Math.max(notes.get(n) || 0, powerVal));
        }
        for (let i = Math.max(0, cursor - capacity); i < cursor; i++) add(stamp[i & mask], kick[i & mask]);
        if (notes.size < 3 || Math.max(...notes.values()) < 0.002) {
          notes.clear();
          for (const hit of events) add(hit.t, hit.power);
        }
        if (!notes.size) return 0;
        const peakVal = Math.max(...notes.values()), total = [0, 0, 0, 0], counts = [0, 0, 0, 0];
        let first;
        for (const [n, level] of notes) {
          if (level < peakVal * 0.08) continue;
          if (first === undefined && level >= peakVal * 0.45) first = n;
          const k = n & 3;
          total[k] += level / peakVal; counts[k]++;
        }
        const weightVal = total.map((v, i) => counts[i] ? v / counts[i] : 0);
        let best = -1, origin = first;
        for (let n = first; n < first + 4; n++) {
          const k = n & 3;
          const rankVal = weightVal[k] + 0.20 * weightVal[(k + 2) & 3] + (n === first ? 0.075 : 0);
          if (rankVal > best) { best = rankVal; origin = n; }
        }
        return origin;
      }
      function read(now) {
        if (!locked || !approved) return null;
        if (sparse && (now >= sparseUntil || now - lastSound > 650 || now - freshAt > 420)) return null;
        const coast = sparse || now - inputTime > 180 && canBridge(now);
        if (!coast && (now - lastSound > Math.max(seasoned(now) ? 750 : 600, period * 1.08) || now - lastSample > (seasoned(now) ? 480 : 335) ||
          now >= recoveryEnd && now - confirmed > period * patience(now))) return null;
        if (barOrigin === null) {
          const bpm = 60000 / period, fastVal = bpm < 115 ? 2 * bpm : bpm;
          if (Math.abs(fastVal - 172) < 5) {
            const e = Meter.evidence(now);
            const coarse = sampleStep > 43;
            if (now - start < (coarse ? 3400 : 1900) && (!e || e.size < (coarse ? 208 : 138))) return null;
            firstPeriod = period;
            if (e && e.score > 6.5 && equivalent(e.p, period) < 0.029) {
              firstPeriod = e.p * Math.round(2 * period / e.p) / 2;
            }
          }
        }
        const position = positionAt(now);
        const age = Math.max(0, now - start);
        barOrigin ??= countIn(now);
        return { bpm: 60000 / period, period, position, firstPeriod, barOrigin, phase: position - Math.floor(position), quality, age, strength: Math.min(1, age / period), now, gridId, coast };
      }
      function trace(now) {
        if (sparse || now - lastSample > 335 || now - lastSound > 560) return null;
        if (locked && now - confirmed < period * 2.2) return { events, p: period, root: zero, certainty: 0.64 };
        if (pending && now - pending.root < pending.p * 1.65)
          return { events, p: pending.p, root: pending.root, certainty: Math.min(0.57, 0.33 + 0.08 * pending.n) };
        const n = events.length;
        if (n >= 3) {
          const a = events[n - 3].t, b = events[n - 2].t, c = events[n - 1].t, p = (c - a) * 0.5;
          if (p >= 315 && p <= 1150 && now - c < 1.35 * p && Math.abs(b - a - p) < Math.min(44, p * 0.09))
            return { events, p, root: c, certainty: 0.28 };
          if (n >= 5 && p >= 158 && p < 315 && now - c < 1.6 * p) {
            const startT = events[n - 5].t, half = (c - startT) * 0.25;
            if (half >= 158 && half < 315 && Math.abs(a - startT - 2 * half) < 32 &&
              Math.abs(b - startT - 3 * half) < 32 && Math.abs(events[n - 4].t - startT - half) < 32) {
              const u = (events[n - 5].power + events[n - 3].power + events[n - 1].power) / 3;
              const v = (events[n - 4].power + events[n - 2].power) / 2;
              if (Math.abs(u - v) > 0.08 * (u + v)) return { events, p: half * 2, root: u > v ? c : b, certainty: 0.26 };
            }
          }
        }
        return { events, p: 0, root: 0, certainty: 0 };
      }
      return {
        reset, restart, feed, read, trace, threshold, canBridge,
        isLocked: () => locked && approved,
        currentBpm: () => (locked && approved && period > 0 ? 60000 / period : 0),
        get epoch() { return epoch; },
        get reason() { return reason; },
        get resampleCount() { return resampleCount; },
        get lastResample() { return lastResample ? { ...lastResample } : null; },
      };
    })();

    const accents = [1, 0.79, 0.91, 0.79];
    let loud = -Infinity;
    const music = (() => {
      let shown = false, due = Infinity, epoch = Tempo.epoch, lastSound = -Infinity;
      let lastPeriod = 0, lastGrid = -Infinity;
      function arm() { shown = false; due = Infinity; }
      function sound(now) {
        if (now - lastSound > 800 && !Tempo.canBridge(now)) arm();
        lastSound = now;
      }
      function accent(now, beat) {
        if (epoch !== Tempo.epoch) { epoch = Tempo.epoch; due = Infinity; }
        if (!beat) { due = Infinity; return false; }
        if (now - lastGrid > 12000 || lastPeriod && Math.abs(beat.period / lastPeriod - 1) > 0.09) arm();
        lastPeriod = beat.period;
        lastGrid = now;
        if (shown) return false;
        if (!Number.isFinite(due)) due = now + beat.period * ((1 - beat.phase) % 1);
        if (now + 8 < due) return false;
        shown = true; return true;
      }
      return { arm, sound, accent };
    })();

    function reset() {
      Tempo.reset(); music.arm(); loud = -Infinity;
    }
    function frame(payload) {
      if (!payload) return;
      const bins = payload.bins;
      const now = payload.time;
      if (!bins || bins.length !== 128 || !Number.isFinite(now)) return;
      let max = 0;
      for (let i = 0; i < 64; i++) {
        const a = bins[i], b = bins[i + 64];
        const level = ((Number.isFinite(a) ? clamp(a, 0, 32) : 0) + (Number.isFinite(b) ? clamp(b, 0, 32) : 0)) * 0.5;
        max = Math.max(max, level * (1 + 0.025 * i));
      }
      const threshold = Tempo.threshold();
      if (max < threshold && !Number.isFinite(loud)) return;
      if (max >= threshold) { loud = now; music.sound(now); }
      Tempo.feed(bins, now);
    }
    function read(now) {
      if (!Number.isFinite(loud)) return null;
      if (now - loud > 850 && !Tempo.canBridge(now)) { reset(); return null; }
      const beat = Tempo.read(now);
      const grid = beat && Score.grid(beat);
      const accent = !beat?.coast && music.accent(now, grid);
      if (!beat) return null;
      return { ...grid, rawBpm: beat.bpm, gridId: beat.gridId, accent, coast: beat.coast };
    }
    function stats() {
      return {
        locked: Tempo.isLocked(),
        bpm: Tempo.currentBpm(),
        resampleCount: Tempo.resampleCount,
        lastResample: Tempo.lastResample,
      };
    }
    return { frame, read, reset, stats, accents };
  }

  function createXiaojiangBeatOutput(clock, opts = {}) {
    let gridId = null, last = -Infinity, locked = false, lastScale = 1;
    return function update(now, lead = 0, frameTime = now, tempoScale = 1) {
      const grid = clock.read(now);
      if (!grid) {
        locked = false;
        return 0;
      }
      const scale = normalizeTempoScale(tempoScale);
      if (grid.accent && !locked) {
        locked = true;
        if (typeof opts.onLock === 'function') opts.onLock();
      }
      if (gridId !== grid.gridId || lastScale !== scale) {
        gridId = grid.gridId;
        lastScale = scale;
        last = -Infinity;
      }
      const effPeriod = grid.period / scale;
      const effBpm = grid.bpm * scale;
      const pickup = 0.13;
      const safeLead = clamp(Number(lead) || 0, -100, 150);
      const position = grid.position * scale + safeLead / effPeriod;
      const beat = Math.floor(position + pickup);
      if (beat > last) {
        last = beat;
        const until = (beat - position) * effPeriod;
        if (until > 0 && typeof opts.onBeat === 'function') {
          opts.onBeat({
            bpm: effBpm,
            rawBpm: grid.rawBpm,
            period: effPeriod,
            beat,
            duration: until,
            span: pickup * effPeriod,
            frameTime,
            strength: clock.accents[beat & 3] * grid.strength,
          });
        }
      }
      return effBpm;
    };
  }

  function createXiaojiangStreamBeat(opts = {}) {
    const clock = createXiaojiangTempo({
      resampleIntervalMs: opts.resampleIntervalMs,
      onResample: opts.onResample,
    });
    const update = createXiaojiangBeatOutput(clock, opts);
    const audioOnMs = clamp(Number.isFinite(Number(opts.audioOnMs)) ? Number(opts.audioOnMs) : 200, 0, 5000);
    const audioOffMs = clamp(Number.isFinite(Number(opts.audioOffMs)) ? Number(opts.audioOffMs) : 1800, 100, 10000);
    const audioPeakMin = Number.isFinite(Number(opts.audioPeakMin)) ? Number(opts.audioPeakMin) : 0.015;
    const audioMeanMin = Number.isFinite(Number(opts.audioMeanMin)) ? Number(opts.audioMeanMin) : 0.0025;
    let running = false;
    let announcedState = 'stopped';
    let announced = 0;
    let announcedHasAudio = false;
    let announcedError = '';
    let hasAudio = false;
    let highSince = -Infinity;
    let lowSince = -Infinity;
    let leadMs = clamp(Number(opts.leadMs) || 0, -100, 150);
    let tempoScale = normalizeTempoScale(opts.tempoScale);
    let rafId = 0;
    let lastFrameTime = -Infinity;
    let lastHostTime = 0;
    let lastWallMs = 0;

    function measureFrameAudio(bins) {
      let maxWeighted = 0;
      let sum = 0;
      for (let i = 0; i < 64; i++) {
        const a = bins[i], b = bins[i + 64];
        const level = ((Number.isFinite(a) ? clamp(a, 0, 32) : 0) + (Number.isFinite(b) ? clamp(b, 0, 32) : 0)) * 0.5;
        sum += level;
        const w = level * (1 + 0.025 * i);
        if (w > maxWeighted) maxWeighted = w;
      }
      const mean = sum / 64;
      return maxWeighted >= audioPeakMin && (mean >= audioMeanMin || maxWeighted >= 0.04);
    }

    function status(state, bpm = 0, nextHasAudio = false, error = '') {
      const cleanHasAudio = Boolean(nextHasAudio);
      const cleanError = String(error || '');
      announcedState = state;
      announced = bpm;
      announcedHasAudio = cleanHasAudio;
      announcedError = cleanError;
      if (typeof opts.onStatus === 'function') {
        opts.onStatus({ state, bpm, hasAudio: cleanHasAudio, error: cleanError });
      }
    }

    function emitIfChanged(state, bpm, nextHasAudio, error = '') {
      const cleanHasAudio = Boolean(nextHasAudio);
      const cleanError = String(error || '');
      if (
        state !== announcedState ||
        Math.round(bpm) !== Math.round(announced) ||
        cleanHasAudio !== announcedHasAudio ||
        cleanError !== announcedError
      ) {
        status(state, bpm, cleanHasAudio, cleanError);
      }
    }

    function updateAudioHysteresis(bins, now) {
      const signal = measureFrameAudio(bins);
      if (signal) {
        lowSince = -Infinity;
        if (!Number.isFinite(highSince)) highSince = now;
        if (!hasAudio && now - highSince >= audioOnMs) {
          hasAudio = true;
        }
      } else {
        highSince = -Infinity;
        if (!Number.isFinite(lowSince)) lowSince = now;
        if (hasAudio && now - lowSince >= audioOffMs) {
          hasAudio = false;
        }
      }
      return signal;
    }

    function nowClock() {
      if (!Number.isFinite(lastFrameTime)) return performance.now();
      return lastHostTime + (performance.now() - lastWallMs);
    }

    function tick(frameTime) {
      if (!running) return;
      rafId = requestAnimationFrame(tick);
      if (!Number.isFinite(lastFrameTime)) return;
      const now = nowClock();
      const bpm = update(now, leadMs, frameTime, tempoScale);
      if (bpm > 0) {
        hasAudio = true;
        if (!Number.isFinite(highSince)) highSince = now;
        lowSince = -Infinity;
        emitIfChanged('active', bpm, true, '');
        return;
      }
      if (hasAudio && now - lastFrameTime >= audioOffMs) {
        hasAudio = false;
        highSince = -Infinity;
      }
      if (hasAudio) {
        emitIfChanged('detecting', 0, true, '');
      } else {
        emitIfChanged('listening', 0, false, '');
      }
    }

    function pushFrame(frame) {
      if (!running || !frame || (!Array.isArray(frame.bins) && !(frame.bins instanceof Float32Array))) return;
      if (frame.bins.length !== 128 || !Number.isFinite(frame.time)) return;
      lastFrameTime = frame.time;
      lastHostTime = frame.time;
      lastWallMs = performance.now();
      updateAudioHysteresis(frame.bins, frame.time);
      clock.frame(frame);
      if (announcedState !== 'active') {
        emitIfChanged(hasAudio ? 'detecting' : 'listening', 0, hasAudio, '');
      }
    }

    function setLeadMs(next) {
      leadMs = clamp(Number(next) || 0, -100, 150);
    }

    function setTempoScale(next) {
      tempoScale = normalizeTempoScale(next);
    }

    function start() {
      if (running) return;
      running = true;
      lastFrameTime = -Infinity;
      hasAudio = false;
      highSince = -Infinity;
      lowSince = -Infinity;
      status('listening', 0, false, '');
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tick);
      }
    }

    function stop() {
      running = false;
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = 0;
      lastFrameTime = -Infinity;
      hasAudio = false;
      highSince = -Infinity;
      lowSince = -Infinity;
      clock.reset();
      status('stopped', 0, false, '');
    }

    return {
      start,
      stop,
      pushFrame,
      setLeadMs,
      setTempoScale,
      reset: () => {
        hasAudio = false;
        highSince = -Infinity;
        lowSince = -Infinity;
        clock.reset();
        if (running) emitIfChanged('listening', 0, false, '');
      },
      state: () => {
        const st = typeof clock.stats === 'function' ? clock.stats() : null;
        return {
          running,
          state: announcedState,
          bpm: announced,
          hasAudio: announcedHasAudio,
          leadMs,
          tempoScale,
          resampleCount: st ? st.resampleCount : 0,
          lastResample: st ? st.lastResample : null,
        };
      },
    };
  }

  function createXiaojiangRhythmController(opts = {}) {
    let settings = {
      audioBeat: false,
      typingHandsOnly: false,
      leadMs: 0,
      tempoScale: 1,
      ...(opts.initial || {}),
    };
    settings.tempoScale = normalizeTempoScale(settings.tempoScale);
    let releaseTimer = 0;
    let period = 0;
    let lastStatus = { state: 'stopped', bpm: 0, hasAudio: false, error: '' };
    const statusListeners = new Set();

    function syncFlags() {
      root.__xjRhythmMusic = period > 0;
      root.__xjRhythmHandsOnly = period > 0 && settings.typingHandsOnly === true;
      root.__XJ_AUDIO_BEAT_LEAD = clamp(Number(settings.leadMs) || 0, -100, 150);
    }

    function release(cancel = false) {
      if (releaseTimer) {
        clearTimeout(releaseTimer);
        releaseTimer = 0;
      }
      if (typeof opts.onRelease === 'function') opts.onRelease(Boolean(cancel));
    }

    const stream = createXiaojiangStreamBeat({
      leadMs: settings.leadMs,
      tempoScale: settings.tempoScale,
      resampleIntervalMs: opts.resampleIntervalMs,
      audioOnMs: opts.audioOnMs,
      audioOffMs: opts.audioOffMs,
      audioPeakMin: opts.audioPeakMin,
      audioMeanMin: opts.audioMeanMin,
      onResample: opts.onResample,
      onLock() {
        if (typeof opts.onLock === 'function') opts.onLock();
      },
      onBeat(beat) {
        if (!settings.audioBeat) return;
        if (releaseTimer) {
          clearTimeout(releaseTimer);
          releaseTimer = 0;
        }
        if (typeof opts.onPress === 'function' && opts.onPress(beat) === false) return;
        releaseTimer = setTimeout(() => release(false), clamp(Math.round(beat.duration || 80), 16, 180));
      },
      onStatus(info) {
        const normalized = {
          state: String((info && info.state) || 'stopped'),
          bpm: Number(info && info.bpm) || 0,
          hasAudio: Boolean(info && info.hasAudio),
          error: String((info && info.error) || ''),
        };
        lastStatus = normalized;
        period = normalized.state === 'active' && normalized.bpm > 0 ? 60000 / normalized.bpm : 0;
        syncFlags();
        if (!period) release(true);
        for (const fn of statusListeners) {
          try { fn(normalized); } catch {}
        }
        if (typeof opts.onStatus === 'function') opts.onStatus(normalized);
      },
    });

    function applyConfig(next = {}) {
      const prevAudio = settings.audioBeat;
      settings = {
        audioBeat: typeof next.audioBeat === 'boolean' ? next.audioBeat : settings.audioBeat,
        typingHandsOnly: typeof next.typingHandsOnly === 'boolean' ? next.typingHandsOnly : settings.typingHandsOnly,
        leadMs: next.leadMs !== undefined ? clamp(Number(next.leadMs) || 0, -100, 150) : settings.leadMs,
        tempoScale: next.tempoScale !== undefined ? normalizeTempoScale(next.tempoScale) : settings.tempoScale,
      };
      stream.setLeadMs(settings.leadMs);
      stream.setTempoScale(settings.tempoScale);
      syncFlags();
      if (settings.audioBeat && (!prevAudio || !stream.state().running)) stream.start();
      else if (!settings.audioBeat && (prevAudio || stream.state().running)) {
        stream.stop();
        release(true);
      }
      return settings;
    }

    if (settings.audioBeat) stream.start();
    syncFlags();

    return {
      applyConfig,
      pushFrame: (frame) => stream.pushFrame(frame),
      getConfig: () => ({ ...settings }),
      getStatus: () => {
        const st = stream.state();
        return {
          ...lastStatus,
          resampleCount: st.resampleCount || 0,
          lastResample: st.lastResample || null,
        };
      },
      onStatus(fn) {
        statusListeners.add(fn);
        return () => statusListeners.delete(fn);
      },
      dispose() {
        stream.stop();
        release(true);
        statusListeners.clear();
        root.__xjRhythmMusic = false;
        root.__xjRhythmHandsOnly = false;
      },
    };
  }

  root.createXiaojiangTempo = createXiaojiangTempo;
  root.createXiaojiangBeatOutput = createXiaojiangBeatOutput;
  root.createXiaojiangStreamBeat = createXiaojiangStreamBeat;
  root.createXiaojiangRhythmController = createXiaojiangRhythmController;
})(typeof globalThis !== 'undefined' ? globalThis : window);
