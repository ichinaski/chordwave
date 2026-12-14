/**
 * Fast iterative Radix-2 Cooley-Tukey FFT for power-of-2 sizes.
 */
export class Radix2FFT {
  readonly size: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly bitRev: Uint32Array;

  constructor(size: number) {
    if ((size & (size - 1)) !== 0 || size < 2) {
      throw new Error(`FFT size must be a power of 2 >= 2, got ${size}`);
    }
    this.size = size;
    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    this.bitRev = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>>= 1;
      }
      this.bitRev[i] = y;
    }
  }

  /** In-place forward complex FFT on separate Float64Array real/imag arrays. */
  forward(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    const bitRev = this.bitRev;
    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    const cosTable = this.cosTable;
    const sinTable = this.sinTable;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let twIdx = 0;
        for (let j = 0; j < half; j++) {
          const wr = cosTable[twIdx];
          const wi = sinTable[twIdx];
          const u = i + j;
          const v = u + half;
          const vr = re[v] * wr - im[v] * wi;
          const vi = re[v] * wi + im[v] * wr;
          re[v] = re[u] - vr;
          im[v] = im[u] - vi;
          re[u] += vr;
          im[u] += vi;
          twIdx += step;
        }
      }
    }
  }
}

/**
 * FFT of real input of a power-of-2 size N (used at N = 4096 by Demucs), computed as a complex FFT
 * of size N/2 on the even/odd samples packed as real/imaginary parts, plus one post-processing pass.
 * The complex FFT is radix-4 (after one radix-2 stage when N/2 is not a power of 4), with the
 * bit reversal folded into the packing step.
 * Tables and scratch buffers are built once in the constructor; calls allocate nothing.
 *
 * Neither direction is normalized: `inverse(forward(x))` returns `N * x`, like an unnormalized DFT pair.
 */
export class RealFFT {
  readonly size: number;
  /** Number of non-redundant bins, N/2 + 1. */
  readonly bins: number;
  /** Size of the complex FFT, N/2. */
  private readonly m: number;
  /** Bit reversal of indices into the complex FFT. */
  private readonly rev: Uint32Array;
  /** Whether the complex FFT starts with one radix-2 stage (N/2 is not a power of 4). */
  private readonly radix2First: boolean;
  /** Radix-4 twiddles, per stage of sub-size L and j < L: cos/sin of W^j, W^2j, W^3j, W = exp(-2*pi*i/4L). */
  private readonly tw4: Float64Array;
  /** cos/sin of -2*pi*k/N for k in [0, N/2), for the real/complex split. */
  private readonly twCos: Float64Array;
  private readonly twSin: Float64Array;
  private readonly zr: Float64Array;
  private readonly zi: Float64Array;

  constructor(size: number) {
    if ((size & (size - 1)) !== 0 || size < 4) {
      throw new Error(`Real FFT size must be a power of 2 >= 4, got ${size}`);
    }
    this.size = size;
    const m = size >> 1;
    this.m = m;
    this.bins = m + 1;
    const bits = Math.round(Math.log2(m));
    this.rev = new Uint32Array(m);
    for (let i = 0; i < m; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>>= 1;
      }
      this.rev[i] = y;
    }
    this.radix2First = bits % 2 === 1;
    let twLen = 0;
    for (let l = this.radix2First ? 2 : 1; l < m; l *= 4) twLen += 6 * l;
    this.tw4 = new Float64Array(twLen);
    let t = 0;
    for (let l = this.radix2First ? 2 : 1; l < m; l *= 4) {
      for (let j = 0; j < l; j++) {
        for (let p = 1; p <= 3; p++) {
          const angle = (-2 * Math.PI * p * j) / (4 * l);
          this.tw4[t++] = Math.cos(angle);
          this.tw4[t++] = Math.sin(angle);
        }
      }
    }
    this.twCos = new Float64Array(m);
    this.twSin = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const angle = (-2 * Math.PI * k) / size;
      this.twCos[k] = Math.cos(angle);
      this.twSin[k] = Math.sin(angle);
    }
    this.zr = new Float64Array(m);
    this.zi = new Float64Array(m);
  }

  /**
   * Forward transform: `input` holds N real samples; `outRe`/`outIm` receive bins 0..N/2
   * (at least N/2 + 1 entries each). `input` is not modified.
   */
  forward(input: Float64Array, outRe: Float64Array, outIm: Float64Array): void {
    const m = this.m;
    const zr = this.zr;
    const zi = this.zi;
    const rev = this.rev;
    // Even samples as real parts, odd ones as imaginary parts, in bit-reversed order.
    if (this.radix2First) {
      // Fold the radix-2 stage in: rev[n + 1] = rev[n] + m/2 for even n.
      for (let n = 0; n < m; n += 2) {
        const s0 = 2 * rev[n];
        const s1 = s0 + m;
        const ar = input[s0];
        const ai = input[s0 + 1];
        const br = input[s1];
        const bi = input[s1 + 1];
        zr[n] = ar + br;
        zi[n] = ai + bi;
        zr[n + 1] = ar - br;
        zi[n + 1] = ai - bi;
      }
    } else {
      for (let n = 0; n < m; n++) {
        const src = 2 * rev[n];
        zr[n] = input[src];
        zi[n] = input[src + 1];
      }
    }
    this.radix4Stages(zr, zi);

    // With E/O the spectra of the even/odd samples: E[k] = (Z[k] + conj(Z[m-k])) / 2,
    // O[k] = (Z[k] - conj(Z[m-k])) / 2i, and X[k] = E[k] + W^k O[k], W = exp(-2*pi*i/N).
    const twCos = this.twCos;
    const twSin = this.twSin;
    outRe[0] = zr[0] + zi[0];
    outIm[0] = 0;
    outRe[m] = zr[0] - zi[0];
    outIm[m] = 0;
    // X[m-k] = conj(E[k] - W^k O[k]), so each k also gives bin m - k.
    for (let k = 1; k <= m >> 1; k++) {
      const ar = zr[k];
      const ai = zi[k];
      const br = zr[m - k];
      const bi = -zi[m - k];
      const er = 0.5 * (ar + br);
      const ei = 0.5 * (ai + bi);
      // (a - b) / 2i = (ai - bi)/2 - i (ar - br)/2
      const or = 0.5 * (ai - bi);
      const oi = -0.5 * (ar - br);
      const wr = twCos[k];
      const wi = twSin[k];
      const tr = or * wr - oi * wi;
      const ti = or * wi + oi * wr;
      outRe[k] = er + tr;
      outIm[k] = ei + ti;
      outRe[m - k] = er - tr;
      outIm[m - k] = ti - ei;
    }
  }

  /**
   * Inverse transform of a Hermitian spectrum given by bins 0..N/2 in `re`/`im`; writes N real samples
   * to `out`, scaled by N (no 1/N). The imaginary parts of bins 0 and N/2 are ignored, as in `irfft`.
   * `re` and `im` are not modified.
   */
  inverse(re: Float64Array, im: Float64Array, out: Float64Array): void {
    const m = this.m;
    const zr = this.zr;
    const zi = this.zi;
    const rev = this.rev;
    const twCos = this.twCos;
    const twSin = this.twSin;
    // 2E[k] = X[k] + conj(X[m-k]), 2O[k] = (X[k] - conj(X[m-k])) W^-k; Z[k] = 2E[k] + i 2O[k].
    // Z goes in conjugated, so the forward FFT computes the inverse one (conjugated back below).
    // Z[k] and Z[k + m/2] land next to each other in bit-reversed order (rev[k + m/2] = rev[k] + 1),
    // so they are computed together and the radix-2 stage, if any, is folded in.
    const half = m >> 1;
    const radix2 = this.radix2First;
    for (let k = 0; k < half; k++) {
      const ar = re[k];
      const ai = k === 0 ? 0 : im[k];
      const br = re[m - k];
      const bi = k === 0 ? 0 : -im[m - k];
      const wr = twCos[k];
      const wi = -twSin[k];
      const dr = ar - br;
      const di = ai - bi;
      const or = dr * wr - di * wi;
      const oi = dr * wi + di * wr;
      const z0r = ar + br - oi;
      const z0i = -(ai + bi + or);

      const k2 = k + half;
      const cr = re[k2];
      const ci = im[k2];
      const xr = re[m - k2];
      const xi = -im[m - k2];
      const w2r = twCos[k2];
      const w2i = -twSin[k2];
      const d2r = cr - xr;
      const d2i = ci - xi;
      const o2r = d2r * w2r - d2i * w2i;
      const o2i = d2r * w2i + d2i * w2r;
      const z1r = cr + xr - o2i;
      const z1i = -(ci + xi + o2r);

      const dst = rev[k];
      if (radix2) {
        zr[dst] = z0r + z1r;
        zi[dst] = z0i + z1i;
        zr[dst + 1] = z0r - z1r;
        zi[dst + 1] = z0i - z1i;
      } else {
        zr[dst] = z0r;
        zi[dst] = z0i;
        zr[dst + 1] = z1r;
        zi[dst + 1] = z1i;
      }
    }
    this.radix4Stages(zr, zi);
    for (let n = 0; n < m; n++) {
      out[2 * n] = zr[n];
      out[2 * n + 1] = -zi[n];
    }
  }

  /**
   * In-place forward complex FFT of size N/2. The caller has already put the input in bit-reversed
   * order and run the leading radix-2 stage, if there is one; this runs the radix-4 stages.
   */
  private radix4Stages(re: Float64Array, im: Float64Array): void {
    const m = this.m;
    const tw = this.tw4;
    let twBase = 0;
    // Radix-4 decimation in time. In bit-reversed order a block of 4L holds the sub-DFTs of the
    // samples with residues 0, 2, 1, 3 (mod 4), in that order.
    for (let l = this.radix2First ? 2 : 1; l < m; l *= 4) {
      const l4 = 4 * l;
      for (let g = 0; g < m; g += l4) {
        for (let j = 0, t = twBase; j < l; j++, t += 6) {
          const i0 = g + j;
          const i1 = i0 + l;
          const i2 = i1 + l;
          const i3 = i2 + l;
          const c1 = tw[t];
          const s1 = tw[t + 1];
          const c2 = tw[t + 2];
          const s2 = tw[t + 3];
          const c3 = tw[t + 4];
          const s3 = tw[t + 5];
          const a0r = re[i0];
          const a0i = im[i0];
          const f1r = re[i2];
          const f1i = im[i2];
          const a1r = f1r * c1 - f1i * s1;
          const a1i = f1r * s1 + f1i * c1;
          const f2r = re[i1];
          const f2i = im[i1];
          const a2r = f2r * c2 - f2i * s2;
          const a2i = f2r * s2 + f2i * c2;
          const f3r = re[i3];
          const f3i = im[i3];
          const a3r = f3r * c3 - f3i * s3;
          const a3i = f3r * s3 + f3i * c3;
          const s02r = a0r + a2r;
          const s02i = a0i + a2i;
          const d02r = a0r - a2r;
          const d02i = a0i - a2i;
          const s13r = a1r + a3r;
          const s13i = a1i + a3i;
          const d13r = a1r - a3r;
          const d13i = a1i - a3i;
          re[i0] = s02r + s13r;
          im[i0] = s02i + s13i;
          re[i1] = d02r + d13i; // d02 - i d13
          im[i1] = d02i - d13r;
          re[i2] = s02r - s13r;
          im[i2] = s02i - s13i;
          re[i3] = d02r - d13i; // d02 + i d13
          im[i3] = d02i + d13r;
        }
      }
      twBase += 6 * l;
    }
  }
}

/** Downmixes stereo to mono and resamples via windowed-sinc (or linear for small ratios) to targetRate. */
export function downmixAndResampleMono(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  return resampleMono(downmixMono(left, right), srcRate, dstRate);
}

/** Averages two channels into one. */
export function downmixMono(left: Float32Array, right: Float32Array): Float32Array {
  const n = left.length;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mono[i] = 0.5 * (left[i] + right[i]);
  }
  return mono;
}

/** Resamples one channel; returns `mono` itself when the rates already match. */
export function resampleMono(mono: Float32Array, srcRate: number, dstRate: number): Float32Array {
  const n = mono.length;
  if (Math.abs(srcRate - dstRate) < 1) return mono;

  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(n / ratio));
  const out = new Float32Array(outLen);

  // Windowed-sinc anti-aliasing filter (half-width 12 taps) when downsampling
  const cutoff = Math.min(1.0, dstRate / srcRate);
  const halfWidth = 12;
  for (let i = 0; i < outLen; i++) {
    const center = i * ratio;
    const cInt = Math.floor(center);
    let sum = 0;
    let wSum = 0;
    const jMin = Math.max(0, cInt - halfWidth);
    const jMax = Math.min(n - 1, cInt + halfWidth);
    for (let j = jMin; j <= jMax; j++) {
      const x = j - center;
      const wx = x * cutoff;
      const sinc = Math.abs(wx) < 1e-8 ? 1.0 : Math.sin(Math.PI * wx) / (Math.PI * wx);
      const hann = 0.5 * (1 + Math.cos((Math.PI * x) / (halfWidth + 1)));
      const w = sinc * hann;
      sum += mono[j] * w;
      wSum += w;
    }
    out[i] = wSum > 0 ? sum / wSum : 0;
  }
  return out;
}

/** Resamples stereo channels to targetRate with windowed-sinc anti-aliasing (used by Demucs when source != 44.1 kHz). */
export function resampleStereoSinc(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
  dstRate: number
): { left: Float32Array; right: Float32Array } {
  if (Math.abs(srcRate - dstRate) < 1) return { left, right };
  const n = left.length;
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(n / ratio));
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);

  const cutoff = Math.min(1.0, dstRate / srcRate);
  const halfWidth = 12;
  for (let i = 0; i < outLen; i++) {
    const center = i * ratio;
    const cInt = Math.floor(center);
    let sumL = 0;
    let sumR = 0;
    let wSum = 0;
    const jMin = Math.max(0, cInt - halfWidth);
    const jMax = Math.min(n - 1, cInt + halfWidth);
    for (let j = jMin; j <= jMax; j++) {
      const x = j - center;
      const wx = x * cutoff;
      const sinc = Math.abs(wx) < 1e-8 ? 1.0 : Math.sin(Math.PI * wx) / (Math.PI * wx);
      const hann = 0.5 * (1 + Math.cos((Math.PI * x) / (halfWidth + 1)));
      const w = sinc * hann;
      sumL += left[j] * w;
      sumR += right[j] * w;
      wSum += w;
    }
    if (wSum > 0) {
      const inv = 1 / wSum;
      outL[i] = sumL * inv;
      outR[i] = sumR * inv;
    }
  }
  return { left: outL, right: outR };
}

/** @deprecated Kept as alias for backwards compatibility; delegates to anti-aliased `resampleStereoSinc`. */
export const resampleStereoLinear = resampleStereoSinc;
