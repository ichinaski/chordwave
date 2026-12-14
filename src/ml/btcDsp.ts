import {
  btcClassToChord,
  chordPitchClasses,
  chordsEqual,
  foldQualityForVocabulary,
  isDiminishedFamilyQuality,
  isMinorFamilyQuality,
  NO_CHORD,
} from '../model/chord';
import {
  BarGrid,
  BTCSettings,
  Chord,
  ChordCandidate,
  ChordMarker,
  KeySignature,
  PitchClass,
} from '../model/types';
import { Radix2FFT } from './fft';

export const BTC_SR = 22_050;
export const BTC_CHUNK_SECONDS = 10.0;
export const BTC_CHUNK_SAMPLES = 220_500;
export const BTC_TIMESTEP = 108;
export const BTC_FRAME_DURATION = BTC_CHUNK_SECONDS / BTC_TIMESTEP;
export const BTC_BINS = 144;
export const BTC_BINS_PER_OCTAVE = 24;
export const BTC_OCTAVES = 6;
export const BTC_HOP = 2048;
export const BTC_CLASSES = 170;

const F_MIN = 440.0 * Math.pow(2.0, (24.0 - 69.0) / 12.0); // C1 ~ 32.7032 Hz
const LOG_EPS = 1e-6;
const FEATURE_MEAN = -2.227987889736;
const FEATURE_STD = 1.719132939444;

interface Tap {
  bin: number;
  re: number;
  im: number;
}

interface OctaveBank {
  nFFT: number;
  fft: Radix2FFT;
  filters: Tap[][];
}

let cachedOctaves: OctaveBank[] | null = null;

function getOctaveBanks(): OctaveBank[] {
  if (cachedOctaves) return cachedOctaves;
  const alpha =
    (Math.pow(2, 2 / BTC_BINS_PER_OCTAVE) - 1) / (Math.pow(2, 2 / BTC_BINS_PER_OCTAVE) + 1);
  const q = 1 / alpha;

  const banks: OctaveBank[] = [];
  for (let oct = 0; oct < BTC_OCTAVES; oct++) {
    const freqs: number[] = [];
    const lengths: number[] = [];
    let maxLen = 0;
    for (let k = 0; k < BTC_BINS_PER_OCTAVE; k++) {
      const f = F_MIN * Math.pow(2, (oct * BTC_BINS_PER_OCTAVE + k) / BTC_BINS_PER_OCTAVE);
      const len = (q * BTC_SR) / f;
      freqs.push(f);
      lengths.push(len);
      if (len > maxLen) maxLen = len;
    }

    const log2n = Math.ceil(Math.log2(maxLen));
    const nFFT = 1 << log2n;
    const halfFFT = nFFT >> 1;
    const fft = new Radix2FFT(nFFT);
    const re = new Float64Array(nFFT);
    const im = new Float64Array(nFFT);
    const filters: Tap[][] = [];

    for (let k = 0; k < BTC_BINS_PER_OCTAVE; k++) {
      const len = lengths[k];
      const freq = freqs[k];
      const startVal = Math.floor(-len / 2);
      const endVal = Math.floor(len / 2);
      const n = Math.ceil(endVal - startVal);
      const omega = (2 * Math.PI * freq) / BTC_SR;

      const wRe = new Float64Array(n);
      const wIm = new Float64Array(n);
      let l1Norm = 0;
      for (let i = 0; i < n; i++) {
        const t = startVal + i;
        const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
        const angle = t * omega;
        const r = hann * Math.cos(angle);
        const imv = hann * Math.sin(angle);
        wRe[i] = r;
        wIm[i] = imv;
        l1Norm += Math.hypot(r, imv);
      }

      // Standard FFT (not vDSP's 2x scaled zrip), so factor is sqrt(len) / (nFFT * l1Norm)
      const scale = l1Norm > 0 ? Math.sqrt(len) / (nFFT * l1Norm) : 0;
      re.fill(0);
      im.fill(0);
      const padLeft = (nFFT - n) >> 1;
      for (let i = 0; i < n; i++) {
        re[padLeft + i] = wRe[i] * scale;
        im[padLeft + i] = wIm[i] * scale;
      }

      fft.forward(re, im);

      let peakMag2 = 0;
      for (let m = 0; m <= halfFFT; m++) {
        const m2 = re[m] * re[m] + im[m] * im[m];
        if (m2 > peakMag2) peakMag2 = m2;
      }
      const thresh2 = peakMag2 * 1e-8;
      const taps: Tap[] = [];
      for (let m = 0; m <= halfFFT; m++) {
        if (re[m] * re[m] + im[m] * im[m] >= thresh2) {
          taps.push({ bin: m, re: re[m], im: im[m] });
        }
      }
      filters.push(taps);
    }

    banks.push({ nFFT, fft, filters });
  }

  cachedOctaves = banks;
  return banks;
}

/**
 * Extracts normalized BTC CQT features in row-major `(frameCount, 144)` layout.
 * Matches Holst's `BTCFeatures.swift`.
 */
export function extractBTCFeatures(mono22k: Float32Array): {
  frameCount: number;
  features: Float32Array;
  duration: number;
} {
  const totalSamples = mono22k.length;
  const duration = totalSamples / BTC_SR;
  if (totalSamples === 0) {
    return { frameCount: 0, features: new Float32Array(0), duration: 0 };
  }

  const ranges: [number, number][] = [];
  let pos = 0;
  while (totalSamples > pos + BTC_CHUNK_SAMPLES) {
    ranges.push([pos, pos + BTC_CHUNK_SAMPLES]);
    pos += BTC_CHUNK_SAMPLES;
  }
  if (pos < totalSamples || ranges.length === 0) {
    ranges.push([pos, totalSamples]);
  }

  const totalFrames = ranges.reduce((acc, [s, e]) => acc + (1 + Math.floor((e - s) / BTC_HOP)), 0);
  const out = new Float32Array(totalFrames * BTC_BINS);
  const banks = getOctaveBanks();
  const maxFFT = banks[0].nFFT;
  const re = new Float64Array(maxFFT);
  const im = new Float64Array(maxFFT);
  const invStd = 1 / FEATURE_STD;

  let frameOffset = 0;
  for (const [rStart, rEnd] of ranges) {
    const chunkLen = rEnd - rStart;
    const chunkFrames = 1 + Math.floor(chunkLen / BTC_HOP);

    for (let oct = 0; oct < BTC_OCTAVES; oct++) {
      const bank = banks[oct];
      const nFFT = bank.nFFT;
      const halfFFT = nFFT >> 1;
      const binBase = oct * BTC_BINS_PER_OCTAVE;
      const reSlice = re.subarray(0, nFFT);
      const imSlice = im.subarray(0, nFFT);

      for (let t = 0; t < chunkFrames; t++) {
        const center = t * BTC_HOP;
        const srcStart = center - halfFFT;
        const srcEnd = center + halfFFT;
        const validStart = Math.max(0, srcStart);
        const validEnd = Math.min(chunkLen, srcEnd);
        const dstStart = validStart - srcStart;

        reSlice.fill(0);
        imSlice.fill(0);
        for (let i = validStart; i < validEnd; i++) {
          reSlice[dstStart + (i - validStart)] = mono22k[rStart + i];
        }

        bank.fft.forward(reSlice, imSlice);

        const rowOffset = (frameOffset + t) * BTC_BINS + binBase;
        for (let k = 0; k < BTC_BINS_PER_OCTAVE; k++) {
          const taps = bank.filters[k];
          let sumRe = 0;
          let sumIm = 0;
          for (let j = 0; j < taps.length; j++) {
            const tap = taps[j];
            const xRe = reSlice[tap.bin];
            const xIm = imSlice[tap.bin];
            sumRe += tap.re * xRe - tap.im * xIm;
            sumIm += tap.re * xIm + tap.im * xRe;
          }
          const mag = Math.hypot(sumRe, sumIm);
          const logged = Math.log(mag + LOG_EPS);
          out[rowOffset + k] = (logged - FEATURE_MEAN) * invStd;
        }
      }
    }
    frameOffset += chunkFrames;
  }

  return { frameCount: totalFrames, features: out, duration };
}

/** Decodes BTC per-frame 170-class probabilities into beat-aligned `ChordMarker[]` via Viterbi + key estimation. */
export function decodeBTCProbabilities(params: {
  probs: Float32Array; // shape (frameCount, 170)
  frameCount: number;
  duration: number;
  grid: BarGrid | null;
  settings: BTCSettings;
}): { chords: ChordMarker[]; key: KeySignature | null } {
  const { probs, frameCount, duration, grid, settings } = params;
  if (frameCount === 0) return { chords: [], key: null };

  // Build vocabulary-folded state table
  const states: Chord[] = [];
  const stateKeyToIdx = new Map<string, number>();
  const classToState = new Int32Array(BTC_CLASSES);

  const getOrAddState = (c: Chord): number => {
    const k = `${c.root ?? 'N'}:${c.quality}`;
    const existing = stateKeyToIdx.get(k);
    if (existing !== undefined) return existing;
    const idx = states.length;
    states.push(c);
    stateKeyToIdx.set(k, idx);
    return idx;
  };

  for (let c = 0; c < 168; c++) {
    const raw = btcClassToChord(c);
    const folded: Chord = {
      root: raw.root,
      quality: foldQualityForVocabulary(raw.quality, settings.vocabulary),
    };
    classToState[c] = getOrAddState(folded);
  }
  classToState[168] = -1; // X -> ignored (matches Holst BTCDetector)
  const noChordState = getOrAddState(NO_CHORD);
  classToState[169] = noChordState;

  const numStates = states.length;

  // Build evaluation slots (beats from BarGrid, or uniform 0.5s grid if no BarGrid yet)
  interface Slot {
    start: number;
    end: number;
    kind: 'bar' | 'halfBar' | 'otherBeat';
  }
  const slots: Slot[] = [];
  if (grid && grid.beats.length >= 2) {
    const halfBeat = Math.floor(grid.beatsPerBar / 2) + 1;
    for (let i = 0; i < grid.beats.length; i++) {
      const b = grid.beats[i];
      const nextT = i + 1 < grid.beats.length ? grid.beats[i + 1].time : duration;
      if (nextT <= b.time + 1e-4) continue;
      let kind: Slot['kind'] = 'otherBeat';
      if (b.beatInBar === 1) kind = 'bar';
      else if (grid.beatsPerBar >= 4 && b.beatInBar === halfBeat) kind = 'halfBar';
      slots.push({ start: b.time, end: nextT, kind });
    }
  } else {
    const step = 0.5;
    for (let t = 0; t < duration - 0.05; t += step) {
      slots.push({ start: t, end: Math.min(duration, t + step), kind: 'bar' });
    }
  }

  if (slots.length === 0) return { chords: [], key: null };

  // Compute beat-averaged log-probability emissions per slot
  const emissions = new Float64Array(slots.length * numStates);
  const noChordBias = -2.5;
  const probAccum = new Float64Array(numStates);

  for (let s = 0; s < slots.length; s++) {
    const fStart = Math.max(0, Math.floor(slots[s].start / BTC_FRAME_DURATION));
    const fEnd = Math.min(frameCount, Math.max(fStart + 1, Math.ceil(slots[s].end / BTC_FRAME_DURATION)));
    probAccum.fill(0);
    let count = 0;
    for (let f = fStart; f < fEnd; f++) {
      const base = f * BTC_CLASSES;
      for (let c = 0; c < BTC_CLASSES; c++) {
        const st = classToState[c];
        if (st >= 0) {
          probAccum[st] += probs[base + c];
        }
      }
      count++;
    }
    const invCount = count > 0 ? 1 / count : 1;
    const rowBase = s * numStates;
    for (let st = 0; st < numStates; st++) {
      const p = Math.max(1e-7, probAccum[st] * invCount);
      emissions[rowBase + st] = Math.log(p) + (st === noChordState ? noChordBias : 0);
    }
  }

  // Viterbi transition costs matching Holst defaults
  const baseChangeCost =
    settings.changeRate === 'fewer' ? 3.5 : settings.changeRate === 'more' ? 0.1 : 1.0;

  const changeCostFor = (kind: Slot['kind']): number => {
    if (kind === 'bar') return baseChangeCost;
    if (kind === 'halfBar') {
      return settings.barSplits === 'never' ? 1e6 : baseChangeCost * 2.5;
    }
    return settings.barSplits === 'anyBeat' ? baseChangeCost * 4.0 : 1e6;
  };

  const T = slots.length;
  const backptr = new Int32Array(T * numStates);
  let prevScore = new Float64Array(numStates);
  let curScore = new Float64Array(numStates);

  for (let st = 0; st < numStates; st++) {
    prevScore[st] = emissions[st];
  }

  for (let t = 1; t < T; t++) {
    const cost = changeCostFor(slots[t].kind);
    let bestPrevIdx = 0;
    let bestPrevVal = prevScore[0];
    for (let st = 1; st < numStates; st++) {
      if (prevScore[st] > bestPrevVal) {
        bestPrevVal = prevScore[st];
        bestPrevIdx = st;
      }
    }

    const rowBase = t * numStates;
    for (let st = 0; st < numStates; st++) {
      const stay = prevScore[st];
      const sw = bestPrevVal - cost;
      if (stay >= sw) {
        curScore[st] = stay + emissions[rowBase + st];
        backptr[rowBase + st] = st;
      } else {
        curScore[st] = sw + emissions[rowBase + st];
        backptr[rowBase + st] = bestPrevIdx;
      }
    }
    const tmp = prevScore;
    prevScore = curScore;
    curScore = tmp;
  }

  // Backtrack best path
  const path = new Int32Array(T);
  let bestFinal = 0;
  for (let st = 1; st < numStates; st++) {
    if (prevScore[st] > prevScore[bestFinal]) bestFinal = st;
  }
  path[T - 1] = bestFinal;
  for (let t = T - 2; t >= 0; t--) {
    path[t] = backptr[(t + 1) * numStates + path[t + 1]];
  }

  // Merge consecutive slots with identical state & compute calibrated match + top-5 candidates
  const temp = settings.vocabulary === 'basic' ? 1.15 : 1.05;
  const chords: ChordMarker[] = [];
  let spanStart = 0;

  const flushSpan = (s0: number, s1: number, stateIdx: number) => {
    const nSlots = s1 - s0;
    const meanEmit = new Float64Array(numStates);
    for (let t = s0; t < s1; t++) {
      const rowBase = t * numStates;
      for (let st = 0; st < numStates; st++) {
        meanEmit[st] += emissions[rowBase + st] / nSlots;
      }
    }
    let maxE = -Infinity;
    for (let st = 0; st < numStates; st++) {
      if (meanEmit[st] > maxE) maxE = meanEmit[st];
    }
    const expVals = new Float64Array(numStates);
    let sumExp = 0;
    for (let st = 0; st < numStates; st++) {
      const v = Math.exp((meanEmit[st] - maxE) / temp);
      expVals[st] = v;
      sumExp += v;
    }

    const chosenChord = states[stateIdx];
    const match = sumExp > 0 ? expVals[stateIdx] / sumExp : 0;

    const ranked: ChordCandidate[] = [];
    for (let st = 0; st < numStates; st++) {
      if (st === stateIdx) continue;
      const share = sumExp > 0 ? expVals[st] / sumExp : 0;
      if (share >= 0.01) {
        ranked.push({ chord: states[st], match: share });
      }
    }
    ranked.sort((a, b) => b.match - a.match);

    chords.push({
      id: crypto.randomUUID(),
      start: slots[s0].start,
      end: slots[s1 - 1].end,
      chord: chosenChord,
      match,
      candidates: ranked.slice(0, 5),
    });
  };

  for (let t = 1; t <= T; t++) {
    if (t === T || !chordsEqual(states[path[t]], states[path[spanStart]])) {
      flushSpan(spanStart, t, path[spanStart]);
      spanStart = t;
    }
  }

  const key = estimateKeyFromChords(chords);
  return { chords, key };
}

// Krumhansl-Kessler key profiles (matches Holst `KeyFinder.swift`).
const KK_MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88] as const;
const KK_MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] as const;

function pearsonCorrelation(a: readonly number[], b: readonly number[]): number {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= a.length;
  meanB /= b.length;

  let num = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    sumA += da * da;
    sumB += db * db;
  }
  const denom = Math.sqrt(sumA * sumB);
  return denom > 0 ? num / denom : 0;
}

/**
 * Ranks keys from most to least likely using Krumhansl-Kessler pitch-class correlation
 * plus a tonic-chord duration bonus (ported from Holst's `KeyFinder.rankedKeys(chords:)`).
 */
export function rankKeysFromChords(chords: readonly ChordMarker[]): KeySignature[] {
  const items: { chord: Chord; dur: number }[] = [];
  const weights = new Array<number>(12).fill(0);
  let totalDur = 0;

  for (const m of chords) {
    if (m.chord.root === null || m.chord.quality === 'noChord') continue;
    const dur = Math.max(0.1, (m.end ?? m.start + 1) - m.start);
    items.push({ chord: m.chord, dur });
    totalDur += dur;
    for (const pc of chordPitchClasses(m.chord)) {
      weights[pc] += dur;
    }
    weights[m.chord.root] += dur * 0.5;
  }

  if (items.length === 0 || totalDur <= 0) return [];

  let minW = weights[0];
  let maxW = weights[0];
  for (let i = 1; i < 12; i++) {
    if (weights[i] < minW) minW = weights[i];
    if (weights[i] > maxW) maxW = weights[i];
  }
  if (maxW - minW <= 1e-9) return [];

  const scored: { key: KeySignature; score: number }[] = [];
  const rotated = new Array<number>(12);
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ['major', 'minor'] as const) {
      const profile = mode === 'major' ? KK_MAJOR_PROFILE : KK_MINOR_PROFILE;
      for (let pc = 0; pc < 12; pc++) {
        rotated[pc] = profile[(pc - tonic + 12) % 12];
      }
      scored.push({
        key: { tonic: tonic as PitchClass, mode },
        score: pearsonCorrelation(weights, rotated),
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);

  // A chord on the tonic with the matching third is strong evidence for that key.
  for (const entry of scored) {
    const { tonic, mode } = entry.key;
    let tonicDur = 0;
    for (const item of items) {
      if (
        item.chord.root === tonic &&
        isMinorFamilyQuality(item.chord.quality) === (mode === 'minor') &&
        !isDiminishedFamilyQuality(item.chord.quality)
      ) {
        tonicDur += item.dur;
      }
    }
    entry.score += (0.3 * tonicDur) / totalDur;
  }
  scored.sort((a, b) => b.score - a.score);

  return scored.map((entry) => entry.key);
}

/** Estimates song key using Krumhansl-Kessler pitch-class profiles + tonic-chord bonus. */
export function estimateKeyFromChords(chords: readonly ChordMarker[]): KeySignature | null {
  return rankKeysFromChords(chords)[0] ?? null;
}
