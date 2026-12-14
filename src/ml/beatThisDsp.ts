import { BarGrid, BeatPoint } from '../model/types';
import { Radix2FFT } from './fft';

export const BEAT_THIS_SR = 22_050;
export const BEAT_THIS_FFT = 1024;
export const BEAT_THIS_HOP = 441;
export const BEAT_THIS_MEL_BINS = 128;
export const BEAT_THIS_FPS = BEAT_THIS_SR / BEAT_THIS_HOP; // 50.0
export const BEAT_THIS_CHUNK_FRAMES = 1500;
export const BEAT_THIS_BORDER_FRAMES = 6;

const F_MIN = 30.0;
const F_MAX = 11_000.0;
const LOG_MULT = 1000.0;

function hzToMelSlaney(hz: number): number {
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  return hz >= minLogHz ? minLogMel + Math.log(hz / minLogHz) / logStep : hz / fSp;
}

function melToHzSlaney(mel: number): number {
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  return mel >= minLogMel ? minLogHz * Math.exp(logStep * (mel - minLogMel)) : fSp * mel;
}

interface SparseMelRow {
  bins: Int32Array;
  weights: Float32Array;
}

let cachedMelBank: SparseMelRow[] | null = null;

function getSlaneyMelBank(): SparseMelRow[] {
  if (cachedMelBank) return cachedMelBank;
  const nFreqs = BEAT_THIS_FFT / 2 + 1;
  const melMin = hzToMelSlaney(F_MIN);
  const melMax = hzToMelSlaney(F_MAX);

  const fPts = new Float64Array(BEAT_THIS_MEL_BINS + 2);
  for (let i = 0; i < BEAT_THIS_MEL_BINS + 2; i++) {
    const m = melMin + ((melMax - melMin) * i) / (BEAT_THIS_MEL_BINS + 1);
    fPts[i] = melToHzSlaney(m);
  }

  const allFreqs = new Float64Array(nFreqs);
  for (let k = 0; k < nFreqs; k++) {
    allFreqs[k] = (k * BEAT_THIS_SR) / BEAT_THIS_FFT;
  }

  const bank: SparseMelRow[] = [];
  for (let m = 0; m < BEAT_THIS_MEL_BINS; m++) {
    const fLeft = fPts[m];
    const fCenter = fPts[m + 1];
    const fRight = fPts[m + 2];
    const bins: number[] = [];
    const weights: number[] = [];
    for (let k = 0; k < nFreqs; k++) {
      const f = allFreqs[k];
      let w = 0;
      if (f > fLeft && f <= fCenter) {
        w = (f - fLeft) / (fCenter - fLeft);
      } else if (f > fCenter && f < fRight) {
        w = (fRight - f) / (fRight - fCenter);
      }
      if (w > 0) {
        bins.push(k);
        weights.push(w);
      }
    }
    bank.push({ bins: new Int32Array(bins), weights: new Float32Array(weights) });
  }
  cachedMelBank = bank;
  return bank;
}

/**
 * Computes Beat This! log-mel spectrogram matching `beat_this.preprocessing.LogMelSpect`:
 * 22,050 Hz mono, n_fft 1024, hop 441 (50 fps), periodic Hann, center reflect padding,
 * normalized by sqrt(n_fft), magnitude (power=1), 128 Slaney mel bins, log1p(1000 * mel).
 * Returns row-major Float32Array of shape `(frameCount, 128)`.
 */
export function computeBeatThisLogMel(mono22k: Float32Array): {
  frames: number;
  spect: Float32Array;
} {
  const n = mono22k.length;
  if (n === 0) return { frames: 0, spect: new Float32Array(0) };

  const pad = BEAT_THIS_FFT / 2;
  const paddedLen = n + 2 * pad;
  const padded = new Float32Array(paddedLen);

  // Reflect padding (matching torch.nn.functional.pad(..., mode='reflect'))
  const reflectIdx = (idx: number): number => {
    if (n <= 1) return 0;
    let i = idx;
    while (i < 0 || i >= n) {
      if (i < 0) i = -i;
      if (i >= n) i = 2 * n - 2 - i;
    }
    return i;
  };

  for (let i = 0; i < pad; i++) {
    padded[i] = mono22k[reflectIdx(i - pad)];
  }
  padded.set(mono22k, pad);
  for (let i = 0; i < pad; i++) {
    padded[pad + n + i] = mono22k[reflectIdx(n + i)];
  }

  const frames = Math.floor((paddedLen - BEAT_THIS_FFT) / BEAT_THIS_HOP) + 1;
  const spect = new Float32Array(frames * BEAT_THIS_MEL_BINS);

  // Periodic Hann window
  const win = new Float64Array(BEAT_THIS_FFT);
  for (let i = 0; i < BEAT_THIS_FFT; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / BEAT_THIS_FFT);
  }

  const fft = new Radix2FFT(BEAT_THIS_FFT);
  const re = new Float64Array(BEAT_THIS_FFT);
  const im = new Float64Array(BEAT_THIS_FFT);
  const mag = new Float32Array(BEAT_THIS_FFT / 2 + 1);
  const invSqrtN = 1.0 / Math.sqrt(BEAT_THIS_FFT);
  const melBank = getSlaneyMelBank();

  for (let f = 0; f < frames; f++) {
    const start = f * BEAT_THIS_HOP;
    for (let i = 0; i < BEAT_THIS_FFT; i++) {
      re[i] = padded[start + i] * win[i];
      im[i] = 0;
    }
    fft.forward(re, im);

    for (let k = 0; k <= BEAT_THIS_FFT / 2; k++) {
      mag[k] = Math.hypot(re[k], im[k]) * invSqrtN;
    }

    const rowBase = f * BEAT_THIS_MEL_BINS;
    for (let m = 0; m < BEAT_THIS_MEL_BINS; m++) {
      const row = melBank[m];
      let sum = 0;
      for (let j = 0; j < row.bins.length; j++) {
        sum += mag[row.bins[j]] * row.weights[j];
      }
      spect[rowBase + m] = Math.log1p(LOG_MULT * sum);
    }
  }

  return { frames, spect };
}

/**
 * Beat This! minimal postprocessor:
 * picks local maxima > 0.0 logit within ±3 frames (±60 ms), snaps downbeats to nearest beat,
 * and builds a clean `BarGrid` with median BPM and 1-based bar/beat numbers.
 */
export function postprocessBeatThis(
  beatLogits: Float32Array,
  downbeatLogits: Float32Array
): BarGrid | null {
  const pickPeaks = (logits: Float32Array): number[] => {
    const T = logits.length;
    const raw: number[] = [];
    for (let t = 0; t < T; t++) {
      const v = logits[t];
      if (v <= 0) continue;
      let isMax = true;
      for (let d = -3; d <= 3; d++) {
        if (d === 0) continue;
        const j = t + d;
        if (j >= 0 && j < T && (logits[j] > v || (logits[j] === v && d < 0))) {
          isMax = false;
          break;
        }
      }
      if (isMax) {
        // Deduplicate adjacent peaks within 7 frames (140 ms)
        if (raw.length === 0 || t - raw[raw.length - 1] >= 7) {
          raw.push(t);
        }
      }
    }
    return raw.map((t) => t / BEAT_THIS_FPS);
  };

  const beatTimes = pickPeaks(beatLogits);
  if (beatTimes.length < 2) return null;
  const downbeatTimes = pickPeaks(downbeatLogits);

  // Snap each downbeat to nearest beat index
  const dbIndices = new Set<number>();
  for (const dt of downbeatTimes) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < beatTimes.length; i++) {
      const d = Math.abs(beatTimes[i] - dt);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestDist < 0.25) {
      dbIndices.add(bestIdx);
    }
  }

  // Estimate beatsPerBar from median interval between consecutive downbeat indices
  const sortedDb = [...dbIndices].sort((a, b) => a - b);
  let beatsPerBar = 4;
  if (sortedDb.length >= 2) {
    const diffs: number[] = [];
    for (let i = 1; i < sortedDb.length; i++) {
      const d = sortedDb[i] - sortedDb[i - 1];
      if (d >= 2 && d <= 7) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      beatsPerBar = diffs[Math.floor(diffs.length / 2)];
    }
  }

  // Median beat interval -> BPM
  const ibis: number[] = [];
  for (let i = 1; i < beatTimes.length; i++) {
    const d = beatTimes[i] - beatTimes[i - 1];
    if (d > 0.2 && d < 2.0) ibis.push(d);
  }
  ibis.sort((a, b) => a - b);
  const medianIbi = ibis.length > 0 ? ibis[Math.floor(ibis.length / 2)] : 0.5;
  const bpm = 60.0 / medianIbi;

  // Assign barIndex (0 for pickup beats before first downbeat, 1-based from first downbeat onward)
  const firstDb = sortedDb.length > 0 ? sortedDb[0] : 0;
  const beats: BeatPoint[] = [];
  let barIndex = firstDb === 0 ? 1 : 0;
  let beatInBar = firstDb === 0 ? 1 : ((beatsPerBar - (firstDb % beatsPerBar)) % beatsPerBar) + 1;

  for (let i = 0; i < beatTimes.length; i++) {
    if (dbIndices.has(i)) {
      if (i > 0 || barIndex === 0) barIndex += 1;
      beatInBar = 1;
    } else if (i > 0) {
      beatInBar += 1;
      if (beatInBar > beatsPerBar) {
        beatInBar = 1;
        if (i >= firstDb) barIndex += 1;
      }
    }
    beats.push({ time: beatTimes[i], beatInBar, barIndex });
  }

  return { bpm, beatsPerBar, beats };
}
