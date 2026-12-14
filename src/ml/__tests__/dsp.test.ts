import { describe, expect, it } from 'vitest';
import { computeBeatThisLogMel, postprocessBeatThis } from '../beatThisDsp';
import { decodeBTCProbabilities, estimateKeyFromChords, extractBTCFeatures } from '../btcDsp';
import { downmixAndResampleMono, Radix2FFT, resampleStereoSinc } from '../fft';
import { formatChord, parseChord } from '../../model/chord';
import { ChordMarker } from '../../model/types';

describe('ML DSP pipeline', () => {
  it('computes accurate Radix2FFT on a pure sinusoid', () => {
    const N = 1024;
    const fft = new Radix2FFT(N);
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    const bin = 16;
    for (let i = 0; i < N; i++) {
      re[i] = Math.cos((2 * Math.PI * bin * i) / N);
    }
    fft.forward(re, im);
    expect(Math.hypot(re[bin], im[bin])).toBeCloseTo(N / 2, 3);
    expect(Math.hypot(re[bin + 1], im[bin + 1])).toBeLessThan(1e-6);
  });

  it('computes finite Beat This! log-mel spectrogram and postprocesses 120 BPM clicks', () => {
    const sr = 22050;
    const dur = 4.0;
    const sig = new Float32Array(sr * dur);
    for (let i = 0; i < sig.length; i++) {
      sig[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    const { frames, spect } = computeBeatThisLogMel(sig);
    expect(frames).toBeGreaterThan(190);
    expect(spect.length).toBe(frames * 128);
    expect(Number.isFinite(spect[0])).toBe(true);

    // Synthetic 120 BPM logits (every 25 frames at 50 fps, downbeat every 100 frames)
    const T = 400;
    const b = new Float32Array(T).fill(-5);
    const d = new Float32Array(T).fill(-5);
    for (let t = 25; t < T; t += 25) b[t] = 5;
    for (let t = 25; t < T; t += 100) d[t] = 5;

    const grid = postprocessBeatThis(b, d);
    expect(grid).not.toBeNull();
    expect(grid!.bpm).toBeCloseTo(120, 1);
    expect(grid!.beatsPerBar).toBe(4);
  });

  it('extracts finite BTC CQT features and decodes synthetic chord probabilities', () => {
    const mono = downmixAndResampleMono(
      new Float32Array(44100 * 2).fill(0.1),
      new Float32Array(44100 * 2).fill(0.1),
      44100,
      22050
    );
    const feat = extractBTCFeatures(mono);
    expect(feat.frameCount).toBeGreaterThan(10);
    expect(feat.features.length).toBe(feat.frameCount * 144);
    expect(Number.isFinite(feat.features[0])).toBe(true);

    // Synthetic probabilities: C major (class 1), F major (class 5*14 + 1 = 71), G major (class 7*14 + 1 = 99)
    const frames = 44;
    const probs = new Float32Array(frames * 170).fill(1e-5);
    for (let f = 0; f < 16; f++) probs[f * 170 + 1] = 0.95;
    for (let f = 16; f < 30; f++) probs[f * 170 + 71] = 0.95;
    for (let f = 30; f < 44; f++) probs[f * 170 + 99] = 0.95;

    const { chords, key } = decodeBTCProbabilities({
      probs,
      frameCount: frames,
      duration: 4.0,
      grid: null,
      settings: { vocabulary: 'basic', barSplits: 'halfBar', changeRate: 'normal' },
    });
    expect(chords.length).toBe(3);
    expect(formatChord(chords[0].chord)).toBe('C');
    expect(formatChord(chords[1].chord)).toBe('F');
    expect(formatChord(chords[2].chord)).toBe('G');
    expect(key?.tonic).toBe(0);
    expect(key?.mode).toBe('major');
  });

  it('estimates song key using Krumhansl-Kessler profiles + tonic bonus (Holst parity)', () => {
    const mk = (specs: [string, number][]): ChordMarker[] => {
      let t = 0;
      return specs.map(([sym, dur], i) => {
        const start = t;
        t += dur;
        return { id: String(i), start, end: t, chord: parseChord(sym)! };
      });
    };

    // Mixolydian rock progression ("All Right Now": A, D, G, E) -> A major, not D major
    const mixolydian = estimateKeyFromChords(
      mk([
        ['A', 4],
        ['D', 2],
        ['G', 1.5],
        ['D', 0.5],
        ['A', 4],
        ['E', 1],
      ])
    );
    expect(mixolydian).toEqual({ tonic: 9, mode: 'major' });

    // Standard minor progression (Am - Dm - E7 - Am) -> A minor
    const minor = estimateKeyFromChords(
      mk([
        ['Am', 4],
        ['Dm', 2],
        ['E7', 2],
        ['Am', 4],
      ])
    );
    expect(minor).toEqual({ tonic: 9, mode: 'minor' });

    // Empty / all N.C. -> null
    expect(estimateKeyFromChords([])).toBeNull();
    expect(estimateKeyFromChords(mk([['N.C.', 4]]))).toBeNull();

    // Flat pitch-class distribution (all 12 chromatic major triads equally) -> null
    const chromatic = estimateKeyFromChords(
      mk(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].map((c) => [c, 1]))
    );
    expect(chromatic).toBeNull();

    // Short sub-1s progression preserves full tonic bonus (scale-invariant)
    const shortA = estimateKeyFromChords(
      mk([
        ['A', 0.25],
        ['D', 0.15],
        ['G', 0.1],
      ])
    );
    expect(shortA).toEqual({ tonic: 9, mode: 'major' });
  });

  it('resampleStereoSinc preserves stereo separation and anti-aliases cleanly', () => {
    const srcRate = 48000;
    const dstRate = 44100;
    const n = srcRate;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / srcRate);
      right[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / srcRate);
    }
    const res = resampleStereoSinc(left, right, srcRate, dstRate);
    expect(res.left.length).toBe(dstRate);
    expect(res.right.length).toBe(dstRate);
    let maxL = 0;
    let maxR = 0;
    for (let i = 100; i < dstRate - 100; i++) {
      if (Math.abs(res.left[i]) > maxL) maxL = Math.abs(res.left[i]);
      if (Math.abs(res.right[i]) > maxR) maxR = Math.abs(res.right[i]);
    }
    expect(maxL).toBeGreaterThan(0.95);
    expect(maxR).toBeCloseTo(0.5, 1);
  });
});
