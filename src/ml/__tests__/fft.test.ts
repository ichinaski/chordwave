import { describe, expect, it } from 'vitest';
import { RealFFT } from '../fft';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };
}

function naiveDft(x: Float64Array): { re: Float64Array; im: Float64Array } {
  const n = x.length;
  const bins = n / 2 + 1;
  const re = new Float64Array(bins);
  const im = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * ((k * t) % n)) / n;
      sr += x[t] * Math.cos(a);
      si += x[t] * Math.sin(a);
    }
    re[k] = sr;
    im[k] = si;
  }
  return { re, im };
}

function naiveInverse(re: Float64Array, im: Float64Array, n: number): Float64Array {
  // Unnormalized inverse of a Hermitian spectrum (imaginary parts of DC and Nyquist ignored).
  const out = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    let s = re[0] + (t % 2 === 0 ? re[n / 2] : -re[n / 2]);
    for (let k = 1; k < n / 2; k++) {
      const a = (2 * Math.PI * ((k * t) % n)) / n;
      s += 2 * (re[k] * Math.cos(a) - im[k] * Math.sin(a));
    }
    out[t] = s;
  }
  return out;
}

function maxAbs(a: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
  return m;
}

function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

describe('RealFFT', () => {
  for (const size of [4, 8, 64, 4096]) {
    it(`matches a naive DFT at size ${size}`, () => {
      const rand = rng(size);
      const x = new Float64Array(size);
      for (let i = 0; i < size; i++) x[i] = rand();
      const fft = new RealFFT(size);
      const re = new Float64Array(size / 2 + 1);
      const im = new Float64Array(size / 2 + 1);
      fft.forward(x, re, im);
      const ref = naiveDft(x);
      const scale = Math.max(maxAbs(ref.re), maxAbs(ref.im));
      expect(maxDiff(re, ref.re) / scale).toBeLessThan(1e-12);
      expect(maxDiff(im, ref.im) / scale).toBeLessThan(1e-12);
    });

    it(`inverts a Hermitian spectrum like a naive inverse DFT at size ${size}`, () => {
      const rand = rng(size + 1);
      const bins = size / 2 + 1;
      const re = new Float64Array(bins);
      const im = new Float64Array(bins);
      for (let k = 0; k < bins; k++) {
        re[k] = rand();
        im[k] = rand(); // Non-zero at DC and Nyquist on purpose: they must be ignored.
      }
      const fft = new RealFFT(size);
      const out = new Float64Array(size);
      fft.inverse(re, im, out);
      const ref = naiveInverse(re, im, size);
      expect(maxDiff(out, ref) / maxAbs(ref)).toBeLessThan(1e-12);
    });
  }

  it('round-trips with a factor of N and leaves its input untouched', () => {
    const size = 4096;
    const rand = rng(7);
    const x = new Float64Array(size);
    for (let i = 0; i < size; i++) x[i] = rand();
    const copy = x.slice();
    const fft = new RealFFT(size);
    const re = new Float64Array(size / 2 + 1);
    const im = new Float64Array(size / 2 + 1);
    const y = new Float64Array(size);
    fft.forward(x, re, im);
    const reCopy = re.slice();
    fft.inverse(re, im, y);
    expect(x).toEqual(copy);
    expect(re).toEqual(reCopy);
    for (let i = 0; i < size; i++) y[i] /= size;
    expect(maxDiff(x, y)).toBeLessThan(1e-14);
  });

  it('rejects sizes that are not powers of two', () => {
    expect(() => new RealFFT(4095)).toThrow();
    expect(() => new RealFFT(2)).toThrow();
  });
});
