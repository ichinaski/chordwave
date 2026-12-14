export interface WaveformPeaks {
  /** Peak absolute amplitude [0..1] per bucket for left channel */
  left: Float32Array;
  /** Peak absolute amplitude [0..1] per bucket for right channel */
  right: Float32Array;
  /** Peak absolute amplitude [0..1] per bucket for mono mix */
  mix: Float32Array;
  buckets: number;
  peaksPerSec: number;
  duration: number;
}

const DEFAULT_PEAKS_PER_SEC = 500; // 2 ms resolution (matches Holst's sharp zoomed-in transients)
const MAX_BUCKETS = 300_000;

/**
 * Extracts high-resolution time-indexed peak envelopes (left, right, mix) at ~500 peaks/sec
 * so zoomed-in waveforms stay razor-sharp and aligned to bar lines with <= 2 ms accuracy.
 */
export function extractWaveformPeaks(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  targetBuckets?: number
): WaveformPeaks {
  const length = left.length;
  const duration = length / sampleRate;
  const desired = targetBuckets ?? Math.min(MAX_BUCKETS, Math.ceil(duration * DEFAULT_PEAKS_PER_SEC));
  const buckets = Math.max(1, Math.min(desired, length));
  const peaksPerSec = duration > 0 ? buckets / duration : DEFAULT_PEAKS_PER_SEC;

  const outL = new Float32Array(buckets);
  const outR = new Float32Array(buckets);
  const outM = new Float32Array(buckets);

  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * length) / buckets);
    const end = Math.max(start + 1, Math.floor(((b + 1) * length) / buckets));
    let peakL = 0;
    let peakR = 0;
    let peakM = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    for (let i = start; i < end; i += stride) {
      const vl = left[i];
      const vr = right[i];
      const al = vl < 0 ? -vl : vl;
      const ar = vr < 0 ? -vr : vr;
      const am = Math.abs(0.5 * (vl + vr));
      if (al > peakL) peakL = al;
      if (ar > peakR) peakR = ar;
      if (am > peakM) peakM = am;
    }
    outL[b] = Math.min(1, peakL);
    outR[b] = Math.min(1, peakR);
    outM[b] = Math.min(1, peakM);
  }

  return { left: outL, right: outR, mix: outM, buckets, peaksPerSec, duration };
}
