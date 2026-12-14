import { describe, expect, it } from 'vitest';
import { encodeWav16 } from '../audioExport';
import { extractWaveformPeaks } from '../waveform';

describe('audioExport & waveform', () => {
  it('encodes valid 16-bit stereo WAV header and samples', () => {
    const l = new Float32Array([0, 0.5, -0.5, 1.0]);
    const r = new Float32Array([0, -0.5, 0.5, -1.0]);
    const wav = encodeWav16(l, r, 44100);
    expect(wav.byteLength).toBe(44 + 4 * 2 * 2);
    const view = new DataView(wav.buffer);
    // "RIFF"
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    // "WAVE"
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16);
    // Last sample: L = +32767, R = -32768
    expect(view.getInt16(44 + 3 * 4, true)).toBe(32767);
    expect(view.getInt16(44 + 3 * 4 + 2, true)).toBe(-32768);
  });

  it('extracts stereo and mix waveform peaks within [0, 1]', () => {
    const n = 4410;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      l[i] = Math.sin((2 * Math.PI * 440 * i) / 44100);
      r[i] = 0.5 * Math.cos((2 * Math.PI * 440 * i) / 44100);
    }
    const peaks = extractWaveformPeaks(l, r, 44100, 64);
    expect(peaks.buckets).toBe(64);
    expect(peaks.left.length).toBe(64);
    expect(peaks.mix.length).toBe(64);
    expect(peaks.left[1]).toBeGreaterThan(0.5);
    expect(peaks.right[1]).toBeLessThanOrEqual(0.51);
  });
});
