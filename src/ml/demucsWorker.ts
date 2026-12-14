import * as ort from 'onnxruntime-web/webgpu';
import { DemucsVariant, StemRole } from '../model/types';
import { resampleStereoSinc } from './fft';
import { downloadDetail, fetchModelWithCache } from './modelCache';
import {
  createDemucsDsp,
  DemucsDsp,
  DEMUCS_SAMPLE_RATE,
  DEMUCS_SEGMENT_SAMPLES,
  DEMUCS_SPEC_BINS,
  DEMUCS_SPEC_FRAMES,
} from './demucsDsp';
import { demucsSpec, ModelSpec } from './modelRegistry';
import { configureOrtWasm } from './ortEnv';

configureOrtWasm();

const DEMUCS_SR = DEMUCS_SAMPLE_RATE;
const SEGMENT_SAMPLES = DEMUCS_SEGMENT_SAMPLES; // ~7.8 s at 44.1 kHz
/** Chunk overlap, as `apply_model(overlap=0.25)`. */
const OVERLAP = 0.25;

export interface DemucsRequest {
  type: 'separate';
  jobId: number;
  variant: DemucsVariant;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  /**
   * For tests: force a provider instead of detecting WebGPU, and optionally a
   * model file other than the registry's (e.g. a local export).
   */
  force?: { provider: 'webgpu' | 'wasm'; spec?: ModelSpec };
}

export interface DemucsProgressMsg {
  type: 'progress';
  jobId: number;
  phase: 'downloading' | 'loading' | 'separating';
  progress: number;
  detail: string;
  provider?: 'webgpu' | 'wasm';
}

export interface DemucsStemResult {
  role: StemRole;
  name: string;
  left: Float32Array;
  right: Float32Array;
}

export interface DemucsResultMsg {
  type: 'result';
  jobId: number;
  variant: DemucsVariant;
  sampleRate: number;
  provider: 'webgpu' | 'wasm';
  elapsedMs: number;
  /** Time spent in the model (`session.run` plus reading outputs) and in our CPU work per chunk. */
  timings: { modelMs: number; cpuMs: number; chunks: number };
  stems: DemucsStemResult[];
}

export interface DemucsErrorMsg {
  type: 'error';
  jobId: number;
  message: string;
}

const STEM_DEFS: Record<DemucsVariant, { role: StemRole; name: string }[]> = {
  htdemucs: [
    { role: 'drums', name: 'Drums' },
    { role: 'bass', name: 'Bass' },
    { role: 'other', name: 'Other' },
    { role: 'vocals', name: 'Vocals' },
  ],
  htdemucs_6s: [
    { role: 'drums', name: 'Drums' },
    { role: 'bass', name: 'Bass' },
    { role: 'other', name: 'Other' },
    { role: 'vocals', name: 'Vocals' },
    { role: 'guitar', name: 'Guitar' },
    { role: 'piano', name: 'Piano' },
  ],
};

type Provider = 'webgpu' | 'wasm';

let cachedSession: { key: string; session: ort.InferenceSession; provider: Provider } | null = null;
let cachedDsp: { numStems: number; dsp: DemucsDsp } | null = null;
let activeAbort: { jobId: number; controller: AbortController } | null = null;
let activeJob: Promise<void> = Promise.resolve();

async function hasWebGPU(): Promise<boolean> {
  const nav = globalThis.navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown | null> };
  };
  if (!nav?.gpu) return false;
  try {
    return (await nav.gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

function postProgress(
  jobId: number,
  phase: DemucsProgressMsg['phase'],
  progress: number,
  detail: string,
  provider?: Provider
): void {
  const msg: DemucsProgressMsg = { type: 'progress', jobId, phase, progress, detail, provider };
  self.postMessage(msg);
}

async function fetchModelBytes(spec: ModelSpec, jobId: number, signal: AbortSignal): Promise<Uint8Array> {
  postProgress(jobId, 'downloading', 0, `Downloading ${spec.name}…`);
  const bytes = await fetchModelWithCache(
    spec,
    (loaded, total) =>
      postProgress(jobId, 'downloading', loaded / Math.max(1, total), downloadDetail(spec.name, loaded, total)),
    signal
  );
  if (signal.aborted) throw new Error('Cancelled');
  return bytes;
}

function compileSession(
  bytes: Uint8Array,
  spec: ModelSpec,
  provider: Provider,
  jobId: number
): Promise<ort.InferenceSession> {
  postProgress(jobId, 'loading', 0.95, `Compiling ${spec.name} on ${provider === 'webgpu' ? 'WebGPU' : 'WASM'}…`, provider);
  return ort.InferenceSession.create(
    bytes,
    provider === 'webgpu'
      ? { executionProviders: ['webgpu'], graphOptimizationLevel: 'basic', preferredOutputLocation: 'cpu' }
      : { executionProviders: ['wasm'] }
  );
}

async function releaseCachedSession(): Promise<void> {
  const old = cachedSession;
  cachedSession = null;
  await old?.session.release().catch(() => {});
}

/** WASM fallback when WebGPU fails mid-song (after model bytes have been freed). */
async function useWasmFallback(
  variant: DemucsVariant,
  jobId: number,
  signal: AbortSignal,
  specOverride?: ModelSpec
) {
  await releaseCachedSession();
  const spec = specOverride ?? demucsSpec(variant);
  const bytes = await fetchModelBytes(spec, jobId, signal);
  const session = await compileSession(bytes, spec, 'wasm', jobId);
  const key = `${variant}_wasm${specOverride ? `_${specOverride.sha256}` : ''}`;
  cachedSession = { key, session, provider: 'wasm' };
  return cachedSession;
}

/**
 * WebGPU when available, else WASM. Fetches the model bytes once so a download
 * or integrity error surfaces directly instead of triggering a WASM fallback,
 * and a WebGPU compile failure reuses the same bytes in memory.
 */
async function getSession(
  variant: DemucsVariant,
  jobId: number,
  signal: AbortSignal,
  force?: DemucsRequest['force']
) {
  const provider: Provider = force?.provider ?? ((await hasWebGPU()) ? 'webgpu' : 'wasm');
  const key = `${variant}_${provider}${force?.spec ? `_${force.spec.sha256}` : ''}`;
  if (cachedSession?.key === key) return cachedSession;
  // A session that already fell back to WASM for this variant stays in use.
  if (!force && cachedSession?.key === `${variant}_wasm`) return cachedSession;

  await releaseCachedSession();
  const spec = force?.spec ?? demucsSpec(variant);
  const bytes = await fetchModelBytes(spec, jobId, signal);
  if (provider === 'wasm') {
    const session = await compileSession(bytes, spec, 'wasm', jobId);
    cachedSession = { key, session, provider };
    return cachedSession;
  }
  try {
    const session = await compileSession(bytes, spec, 'webgpu', jobId);
    cachedSession = { key, session, provider };
    return cachedSession;
  } catch (err) {
    if (signal.aborted) throw err;
    console.warn('WebGPU session init failed, falling back to WASM:', err);
    const session = await compileSession(bytes, spec, 'wasm', jobId);
    const fallbackKey = `${variant}_wasm${force?.spec ? `_${force.spec.sha256}` : ''}`;
    cachedSession = { key: fallbackKey, session, provider: 'wasm' };
    return cachedSession;
  }
}

function getDsp(numStems: number): DemucsDsp {
  if (cachedDsp?.numStems !== numStems) cachedDsp = { numStems, dsp: createDemucsDsp(numStems) };
  return cachedDsp.dsp;
}

/** `apply_model`'s chunk weight: a triangle across the whole segment, peaking at 1. */
function triangularWeight(length: number): Float32Array {
  const half = length >> 1;
  const w = new Float32Array(length);
  for (let i = 0; i < length; i++) w[i] = (i < half ? i + 1 : length - i) / half;
  return w;
}

/** Mean and standard deviation of the mono mix, as `demucs/api.py` normalizes the track. */
function trackStats(left: Float32Array, right: Float32Array): { mean: number; std: number } {
  const n = left.length;
  if (n === 0) return { mean: 0, std: 1 };
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (left[i] + right[i]) * 0.5;
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (left[i] + right[i]) * 0.5 - mean;
    sq += d * d;
  }
  return { mean, std: Math.sqrt(sq / Math.max(1, n - 1)) + 1e-8 };
}

self.onmessage = (ev: MessageEvent<DemucsRequest | { type: 'cancel'; jobId?: number }>) => {
  if (ev.data.type === 'cancel') {
    if (ev.data.jobId === undefined || activeAbort?.jobId === ev.data.jobId) {
      activeAbort?.controller.abort();
    }
    return;
  }

  const req = ev.data;
  activeAbort?.controller.abort();
  const controller = new AbortController();
  activeAbort = { jobId: req.jobId, controller };

  // Serialize jobs so a cancelled run finishes unwinding before the next job
  // touches cachedSession or cachedDsp.
  activeJob = activeJob.then(() => runJob(req, controller.signal));
};

async function runJob(req: DemucsRequest, signal: AbortSignal): Promise<void> {
  const { jobId, variant, left, right, sampleRate, force } = req;
  const t0 = performance.now();

  try {
    if (signal.aborted) throw new Error('Cancelled');
    let { session, provider } = await getSession(variant, jobId, signal, force);
    if (signal.aborted) throw new Error('Cancelled');

    const src44 = resampleStereoSinc(left, right, sampleRate, DEMUCS_SR);
    const n = src44.left.length;
    const stemDefs = STEM_DEFS[variant];
    const numStems = stemDefs.length;
    const dsp = getDsp(numStems);

    // Track-level normalization, as demucs/api.py: the model is sensitive to a DC offset.
    const { mean, std } = trackStats(src44.left, src44.right);
    const mixL = new Float32Array(n);
    const mixR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      mixL[i] = (src44.left[i] - mean) / std;
      mixR[i] = (src44.right[i] - mean) / std;
    }

    const outLeft = Array.from({ length: numStems }, () => new Float32Array(n));
    const outRight = Array.from({ length: numStems }, () => new Float32Array(n));
    const total = new Float32Array(n);

    // Chunking as apply_model(split=True, overlap=0.25, shifts=0): each chunk is a full
    // segment centred on its span with real neighbouring audio (TensorChunk.padded), and
    // its centre is trimmed back out (center_trim) and weighted by a triangle.
    const L = SEGMENT_SAMPLES;
    const stride = Math.floor((1 - OVERLAP) * L);
    const weight = triangularWeight(L);
    const offsets: number[] = [];
    for (let offset = 0; offset < n; offset += stride) offsets.push(offset);

    const segL = new Float32Array(L);
    const segR = new Float32Array(L);
    const stemL = new Float32Array(L);
    const stemR = new Float32Array(L);

    let modelMs = 0;
    let cpuMs = 0;
    for (let idx = 0; idx < offsets.length; idx++) {
      if (signal.aborted) throw new Error('Cancelled');
      const tCpu0 = performance.now();
      const offset = offsets[idx];
      const length = Math.min(n - offset, L);
      const lead = (L - length) >> 1;
      const start = offset - lead;
      const lo = Math.max(0, start);
      const hi = Math.min(n, start + L);

      postProgress(
        jobId,
        'separating',
        idx / offsets.length,
        `Separating chunk ${idx + 1}/${offsets.length} (${provider.toUpperCase()})…`,
        provider
      );

      segL.fill(0);
      segR.fill(0);
      segL.set(mixL.subarray(lo, hi), lo - start);
      segR.set(mixR.subarray(lo, hi), lo - start);

      const { mix, spec } = dsp.prepare(segL, segR);
      const feeds = {
        mix: new ort.Tensor('float32', mix, [1, 2, L]),
        spec: new ort.Tensor('float32', spec, [1, 4, DEMUCS_SPEC_BINS, DEMUCS_SPEC_FRAMES]),
      };

      const tModel0 = performance.now();
      cpuMs += tModel0 - tCpu0;
      let results: ort.InferenceSession.OnnxValueMapType;
      try {
        try {
          results = await session.run(feeds);
        } catch (err) {
          if (provider === 'wasm' || signal.aborted) throw err;
          // WebGPU failed mid-song (e.g. device lost): retry this chunk on WASM and stay there.
          console.warn('WebGPU run failed, retrying on WASM:', err);
          ({ session, provider } = await useWasmFallback(variant, jobId, signal, force?.spec));
          if (signal.aborted) throw new Error('Cancelled');
          results = await session.run(feeds);
        }
      } finally {
        feeds.mix.dispose();
        feeds.spec.dispose();
      }

      const stemsTimeT = results.stems_time;
      const stemsSpecT = results.stems_spec;
      try {
        const stemsTime = (await stemsTimeT.getData()) as Float32Array;
        const stemsSpec = (await stemsSpecT.getData()) as Float32Array;
        const tCpu1 = performance.now();
        modelMs += tCpu1 - tModel0;

        for (let s = 0; s < numStems; s++) {
          stemL.set(stemsTime.subarray(2 * s * L, (2 * s + 1) * L));
          stemR.set(stemsTime.subarray((2 * s + 1) * L, (2 * s + 2) * L));
          dsp.addSpectralStem(stemsSpec, s, stemL, stemR);
          const dstL = outLeft[s];
          const dstR = outRight[s];
          for (let i = 0; i < length; i++) {
            dstL[offset + i] += weight[i] * stemL[lead + i];
            dstR[offset + i] += weight[i] * stemR[lead + i];
          }
        }
        for (let i = 0; i < length; i++) total[offset + i] += weight[i];
        cpuMs += performance.now() - tCpu1;
      } finally {
        stemsTimeT?.dispose();
        stemsSpecT?.dispose();
      }
    }

    for (let i = 0; i < n; i++) {
      const scale = std / total[i];
      for (let s = 0; s < numStems; s++) {
        outLeft[s][i] = outLeft[s][i] * scale + mean;
        outRight[s][i] = outRight[s][i] * scale + mean;
      }
    }

    const stems: DemucsStemResult[] = stemDefs.map((def, idx) => ({
      role: def.role,
      name: def.name,
      left: outLeft[idx],
      right: outRight[idx],
    }));

    const transferables = stems.flatMap((s) => [s.left.buffer, s.right.buffer]);
    const resMsg: DemucsResultMsg = {
      type: 'result',
      jobId,
      variant,
      sampleRate: DEMUCS_SR,
      provider,
      elapsedMs: performance.now() - t0,
      timings: { modelMs, cpuMs, chunks: offsets.length },
      stems,
    };
    postProgress(jobId, 'separating', 1, 'Done');
    self.postMessage(resMsg, transferables);
  } catch (err) {
    const msg: DemucsErrorMsg = {
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
}
