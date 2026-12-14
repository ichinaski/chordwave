/**
 * CPU side of HTDemucs: the STFT that makes the model's `spec` input and the inverse STFT
 * of its `stems_spec` output. The arithmetic follows `_spec`, `_magnitude`, `_mask` and `_ispec` in
 * adefossez/demucs `demucs/htdemucs.py` (with `spectro`/`ispectro` from `demucs/spec.py`):
 *
 * - `_spec`: reflect-pad the segment by 1,536 on the left and 1,536 + (336 * 1024 - 343,980) = 1,620 on
 *   the right, then `torch.stft(n_fft=4096, hop=1024, periodic Hann, normalized=True, center=True,
 *   pad_mode='reflect')`, which reflect-pads another 2,048 on each side and scales by 1/sqrt(4096).
 *   That gives 2,049 bins by 340 frames; the last bin is dropped and frames 2..337 are kept.
 * - `_magnitude` (complex-as-channels): `spec[c * 2 + reim][bin][frame]`, channels L re, L im, R re, R im.
 * - `_mask` reads `stems_spec[stem][c * 2 + reim][bin][frame]` the same way.
 * - `_ispec`: add the dropped bin back as zeros, add two zero frames on each side, then
 *   `torch.istft(normalized=True, center=True, length=339 * 1024)` and keep samples 1,536..1,536+343,980.
 *
 * Two simplifications, both exact:
 * - Kept frame t (STFT frame t + 2) starts at (t + 2) * 1024 - 2048 = t * 1024 in the 1,536/1,620-padded
 *   signal, and the last kept frame ends exactly at its end, so no kept frame reads the 2,048-sample
 *   centering pad. It is checked for validity but never materialized.
 * - Every output sample is covered by exactly four of the 340 istft frames (near the edges, some of
 *   those are `_ispec`'s zero frames, which still count in the envelope), so the istft window envelope
 *   sum(w^2) depends only on the position within the frame modulo the hop. It is folded into a
 *   synthesis window together with the 1/sqrt(N) normalization.
 */
import { RealFFT } from './fft';

export const DEMUCS_SAMPLE_RATE = 44100;
/** Samples per model segment (7.8 s at 44.1 kHz). */
export const DEMUCS_SEGMENT_SAMPLES = 343980;
export const DEMUCS_NFFT = 4096;
export const DEMUCS_HOP = DEMUCS_NFFT / 4;
/** Frequency bins in the model's spectrogram (the Nyquist bin is dropped). */
export const DEMUCS_SPEC_BINS = DEMUCS_NFFT / 2;
/** Frames in the model's spectrogram: ceil(segment / hop). */
export const DEMUCS_SPEC_FRAMES = Math.ceil(DEMUCS_SEGMENT_SAMPLES / DEMUCS_HOP);

const N = DEMUCS_NFFT;
const HOP = DEMUCS_HOP;
const SEG = DEMUCS_SEGMENT_SAMPLES;
const BINS = DEMUCS_SPEC_BINS;
const FRAMES = DEMUCS_SPEC_FRAMES;
/** Size of one [bin, frame] plane of the spectrogram. */
const PLANE = BINS * FRAMES;
/** `_spec`'s own reflect padding: hl // 2 * 3. */
const PAD = (HOP >> 1) * 3;
const PAD_RIGHT = PAD + FRAMES * HOP - SEG;
const PADDED = SEG + PAD + PAD_RIGHT;
/** torch.stft's centering pad. */
const CENTER = N >> 1;
/** `_spec` keeps STFT frames from this index on (and `_ispec` adds as many zero frames back). */
const FRAME_OFFSET = 2;
/**
 * Frames transformed together, so the model's [bin][frame] layout is read and written in runs of this
 * many frames. 48 divides 336; from about 32 up the speed hardly changes (block buffers: 1.6 MB).
 */
const FRAME_BLOCK = 48;
/**
 * Stride of one frame's spectrum (N/2 + 1 bins) in the block buffers, rounded up to a multiple of 8
 * doubles and kept off powers of two. Measured in Node, the transposing loops ran several times faster
 * this way than at a stride of 2,049 or 2,048 (likely alignment and cache-set conflicts; not verified).
 */
const BLOCK_STRIDE = (N / 2 + 1 + 7) & ~7;

export interface DemucsDsp {
  /**
   * Waveform and spectrogram inputs for one segment, written into this instance's buffers.
   * `left`/`right` must hold exactly one segment (343,980 samples) each, otherwise this throws: the
   * caller builds the full chunk, padded with real neighbouring audio as `apply_model`'s
   * `TensorChunk.padded` does.
   * The returned arrays (`mix [1, 2, 343980]`, `spec [1, 4, 2048, 336]`) are owned by this instance
   * and overwritten by the next call.
   */
  prepare(left: Float32Array, right: Float32Array): { mix: Float32Array; spec: Float32Array };
  /**
   * Adds the inverse STFT of `stem`'s spectral output into `outLeft`/`outRight` (one segment each),
   * read straight from the model's `stems_spec [1, S, 4, 2048, 336]` layout. `stemsSpec` is not modified.
   */
  addSpectralStem(
    stemsSpec: Float32Array,
    stem: number,
    outLeft: Float32Array,
    outRight: Float32Array
  ): void;
}

/**
 * Writes `src` reflect-padded (edge sample not repeated, like `torch.nn.functional.pad(mode='reflect')`)
 * into `dst`, which must hold `padLeft + src.length + padRight` samples. Throws when a pad is not
 * shorter than `src`, where a reflection is undefined, instead of clamping.
 */
export function reflectPadInto(
  src: ArrayLike<number>,
  dst: Float64Array | Float32Array,
  padLeft: number,
  padRight: number
): void {
  const len = src.length;
  checkReflectPad(len, padLeft, padRight);
  if (dst.length !== padLeft + len + padRight) {
    throw new Error(`Reflect pad: destination holds ${dst.length}, expected ${padLeft + len + padRight}`);
  }
  for (let i = 0; i < padLeft; i++) dst[i] = src[padLeft - i];
  for (let i = 0; i < len; i++) dst[padLeft + i] = src[i];
  for (let i = 0; i < padRight; i++) dst[padLeft + len + i] = src[len - 2 - i];
}

function checkReflectPad(len: number, padLeft: number, padRight: number): void {
  if (!Number.isInteger(padLeft) || !Number.isInteger(padRight) || padLeft < 0 || padRight < 0) {
    throw new Error(`Reflect pad: invalid padding (${padLeft}, ${padRight})`);
  }
  if (padLeft >= len || padRight >= len) {
    throw new Error(`Reflect pad: padding (${padLeft}, ${padRight}) must be shorter than the input (${len})`);
  }
}

// Layout invariants the simplifications in the header rely on, checked once at load.
if (FRAME_OFFSET * HOP !== CENTER) {
  throw new Error('Demucs DSP: kept frames would read the centering pad');
}
if ((FRAMES - 1) * HOP + N !== PADDED) {
  throw new Error('Demucs DSP: kept frames do not span the padded segment');
}
// Output sample n sits at n + CENTER + PAD in the istft buffer of FRAMES + 2 * FRAME_OFFSET frames;
// it is covered by four frames when that position is in [3 * HOP, (FRAMES + 2 * FRAME_OFFSET) * HOP).
if (CENTER + PAD < 3 * HOP || SEG - 1 + CENTER + PAD >= (FRAMES + 2 * FRAME_OFFSET) * HOP || N !== 4 * HOP) {
  throw new Error('Demucs DSP: some output sample is not covered by exactly four frames');
}
// The centering pad applies to the padded signal; it is never read but must still be valid.
checkReflectPad(PADDED, CENTER, CENTER);

export function createDemucsDsp(numStems: number): DemucsDsp {
  if (!Number.isInteger(numStems) || numStems < 1) {
    throw new Error(`Demucs DSP: invalid stem count ${numStems}`);
  }
  const rfft = new RealFFT(N);

  // Periodic Hann, as torch.hann_window(4096).
  const window = new Float64Array(N);
  for (let n = 0; n < N; n++) window[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);

  const analysisScale = 1 / Math.sqrt(N);
  // istft: irfft (1/N) of the spectrum times sqrt(N), windowed, divided by the window envelope.
  const synthesis = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    const r = n % HOP;
    let env = 0;
    for (let j = r; j < N; j += HOP) env += window[j] * window[j];
    synthesis[n] = (window[n] * Math.sqrt(N)) / N / env;
  }

  const mix = new Float32Array(2 * SEG);
  const spec = new Float32Array(4 * PLANE);
  const prepared = { mix, spec };
  const mixChannels = [mix.subarray(0, SEG), mix.subarray(SEG, 2 * SEG)];
  const stemSize = 4 * PLANE;
  const stemsSize = numStems * stemSize;

  const padded = new Float64Array(PADDED);
  const frame = new Float64Array(N);
  const blockRe = new Float64Array(FRAME_BLOCK * BLOCK_STRIDE);
  const blockIm = new Float64Array(FRAME_BLOCK * BLOCK_STRIDE);
  const blockReViews: Float64Array[] = [];
  const blockImViews: Float64Array[] = [];
  for (let j = 0; j < FRAME_BLOCK; j++) {
    blockReViews.push(blockRe.subarray(j * BLOCK_STRIDE, (j + 1) * BLOCK_STRIDE));
    blockImViews.push(blockIm.subarray(j * BLOCK_STRIDE, (j + 1) * BLOCK_STRIDE));
  }
  const ola = new Float64Array(SEG);

  function stftChannel(ch: number): void {
    reflectPadInto(mixChannels[ch], padded, PAD, PAD_RIGHT);
    const reBase = 2 * ch * PLANE;
    const imBase = reBase + PLANE;
    for (let t0 = 0; t0 < FRAMES; t0 += FRAME_BLOCK) {
      const count = Math.min(FRAME_BLOCK, FRAMES - t0);
      for (let j = 0; j < count; j++) {
        const start = (t0 + j) * HOP;
        for (let n = 0; n < N; n++) frame[n] = padded[start + n] * window[n];
        rfft.forward(frame, blockReViews[j], blockImViews[j]);
      }
      for (let k = 0; k < BINS; k++) {
        const row = k * FRAMES + t0;
        for (let j = 0; j < count; j++) {
          spec[reBase + row + j] = blockRe[j * BLOCK_STRIDE + k] * analysisScale;
          spec[imBase + row + j] = blockIm[j * BLOCK_STRIDE + k] * analysisScale;
        }
      }
    }
  }

  function istftChannel(stemsSpec: Float32Array, base: number, out: Float32Array): void {
    const reBase = base;
    const imBase = base + PLANE;
    ola.fill(0);
    for (let t0 = 0; t0 < FRAMES; t0 += FRAME_BLOCK) {
      const count = Math.min(FRAME_BLOCK, FRAMES - t0);
      for (let k = 0; k < BINS; k++) {
        const row = k * FRAMES + t0;
        for (let j = 0; j < count; j++) {
          blockRe[j * BLOCK_STRIDE + k] = stemsSpec[reBase + row + j];
          blockIm[j * BLOCK_STRIDE + k] = stemsSpec[imBase + row + j];
        }
      }
      for (let j = 0; j < count; j++) {
        // The dropped Nyquist bin comes back as zero.
        blockRe[j * BLOCK_STRIDE + BINS] = 0;
        blockIm[j * BLOCK_STRIDE + BINS] = 0;
        rfft.inverse(blockReViews[j], blockImViews[j], frame);
        // Kept frame t covers output samples t * HOP - PAD .. + N - 1.
        const start = (t0 + j) * HOP - PAD;
        const nMin = Math.max(0, -start);
        const nMax = Math.min(N, SEG - start);
        for (let n = nMin; n < nMax; n++) ola[start + n] += frame[n] * synthesis[n];
      }
    }
    for (let i = 0; i < SEG; i++) out[i] += ola[i];
  }

  return {
    prepare(left, right) {
      if (left.length !== SEG || right.length !== SEG) {
        throw new Error(
          `Demucs DSP: each channel must hold exactly ${SEG} samples (got ${left.length} and ${right.length})`
        );
      }
      mixChannels[0].set(left);
      mixChannels[1].set(right);
      stftChannel(0);
      stftChannel(1);
      return prepared;
    },

    addSpectralStem(stemsSpec, stem, outLeft, outRight) {
      if (stemsSpec.length !== stemsSize) {
        throw new Error(
          `Demucs DSP: stems_spec holds ${stemsSpec.length} values, expected ${stemsSize} (${numStems} stems)`
        );
      }
      if (!Number.isInteger(stem) || stem < 0 || stem >= numStems) {
        throw new Error(`Demucs DSP: stem ${stem} out of range for ${numStems} stems`);
      }
      if (outLeft.length !== SEG || outRight.length !== SEG) {
        throw new Error(`Demucs DSP: outputs must hold ${SEG} samples`);
      }
      const base = stem * stemSize;
      istftChannel(stemsSpec, base, outLeft);
      istftChannel(stemsSpec, base + 2 * PLANE, outRight);
    },
  };
}
