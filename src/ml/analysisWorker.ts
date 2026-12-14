import * as ort from 'onnxruntime-web/webgpu';
import { BarGrid, BTCSettings, ChordMarker, KeySignature } from '../model/types';
import {
  BEAT_THIS_BORDER_FRAMES,
  BEAT_THIS_CHUNK_FRAMES,
  BEAT_THIS_MEL_BINS,
  BEAT_THIS_SR,
  computeBeatThisLogMel,
  postprocessBeatThis,
} from './beatThisDsp';
import {
  BTC_BINS,
  BTC_CLASSES,
  BTC_SR,
  BTC_TIMESTEP,
  decodeBTCProbabilities,
  extractBTCFeatures,
} from './btcDsp';
import { resampleMono } from './fft';
import { downloadDetail, fetchModelWithCache } from './modelCache';
import { MODEL_SPECS, ModelSpec } from './modelRegistry';
import { configureOrtWasm } from './ortEnv';

configureOrtWasm();

export interface AnalysisRequest {
  type: 'analyze';
  jobId: number;
  runTempo: boolean;
  runChords: boolean;
  /** The recording downmixed to mono (`downmixMono`), at `sampleRate`. */
  mono: Float32Array;
  sampleRate: number;
  existingGrid: BarGrid | null;
  btcSettings: BTCSettings;
}

export interface AnalysisProgressMsg {
  type: 'progress';
  jobId: number;
  progress: number;
  detail: string;
}

export interface AnalysisResultMsg {
  type: 'result';
  jobId: number;
  grid: BarGrid | null;
  chords: ChordMarker[] | null;
  key: KeySignature | null;
  elapsedMs: number;
}

export interface AnalysisErrorMsg {
  type: 'error';
  jobId: number;
  message: string;
}

type Provider = 'webgpu' | 'wasm';
interface CachedSession {
  session: ort.InferenceSession;
  provider: Provider;
}

let beatSession: CachedSession | null = null;
let btcSession: CachedSession | null = null;
let activeAbort: { jobId: number; controller: AbortController } | null = null;
let activeJob: Promise<void> = Promise.resolve();

function postProgress(jobId: number, progress: number, detail: string): void {
  const msg: AnalysisProgressMsg = { type: 'progress', jobId, progress, detail };
  self.postMessage(msg);
}

/**
 * Downloads a model and creates its session. The model bytes are local to this
 * function, so they can be freed as soon as the session exists.
 */
async function loadSession(
  spec: ModelSpec,
  signal: AbortSignal,
  onProgress: (fraction: number, detail: string) => void,
  preferWebGPU = true
): Promise<CachedSession> {
  onProgress(0, `Downloading ${spec.name}…`);
  const bytes = await fetchModelWithCache(
    spec,
    (l, t) => onProgress(l / Math.max(1, t), downloadDetail(spec.name, l, t)),
    signal
  );
  if (signal.aborted) throw new Error('Cancelled');
  onProgress(1, `Loading ${spec.name}…`);
  return createSession(bytes, preferWebGPU);
}

async function createSession(bytes: Uint8Array, preferWebGPU = true): Promise<CachedSession> {
  if (preferWebGPU && typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'basic',
      });
      return { session, provider: 'webgpu' };
    } catch (err) {
      console.warn('Analysis WebGPU init failed, using WASM:', err);
    }
  }
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  return { session, provider: 'wasm' };
}

async function releaseSession(cached: CachedSession | null): Promise<void> {
  await cached?.session.release().catch(() => {});
}

async function runBeatThis(
  jobId: number,
  mono22k: Float32Array,
  signal: AbortSignal
): Promise<BarGrid | null> {
  if (!beatSession) {
    beatSession = await loadSession(MODEL_SPECS.beat_this, signal, (f, detail) =>
      postProgress(jobId, f < 1 ? 0.05 + 0.25 * f : 0.32, detail)
    );
  }

  postProgress(jobId, 0.35, 'Computing log-mel spectrogram…');
  const { frames: T, spect } = computeBeatThisLogMel(mono22k);
  if (T === 0) return null;

  const step = BEAT_THIS_CHUNK_FRAMES - 2 * BEAT_THIS_BORDER_FRAMES;
  const starts: number[] = [];
  if (T > BEAT_THIS_BORDER_FRAMES) {
    for (let s = -BEAT_THIS_BORDER_FRAMES; s < T - BEAT_THIS_BORDER_FRAMES; s += step) {
      starts.push(s);
    }
    if (T > step && starts.length > 0) {
      starts[starts.length - 1] = T - (BEAT_THIS_CHUNK_FRAMES - BEAT_THIS_BORDER_FRAMES);
    }
  } else {
    starts.push(-BEAT_THIS_BORDER_FRAMES);
  }

  const beatLogits = new Float32Array(T).fill(-1000);
  const downbeatLogits = new Float32Array(T).fill(-1000);
  const buf = new Float32Array(BEAT_THIS_CHUNK_FRAMES * BEAT_THIS_MEL_BINS);
  const mask = new Float32Array(BEAT_THIS_CHUNK_FRAMES);

  for (let idx = starts.length - 1; idx >= 0; idx--) {
    if (signal.aborted) throw new Error('Cancelled');
    const s = starts[idx];
    const doneIdx = starts.length - 1 - idx;
    postProgress(
      jobId,
      0.4 + 0.5 * (doneIdx / starts.length),
      `Detecting beats (${doneIdx + 1}/${starts.length})…`
    );

    buf.fill(0);
    mask.fill(0);

    const srcS = Math.max(s, 0);
    const srcE = Math.min(s + BEAT_THIS_CHUNK_FRAMES, T);
    const dstR = Math.max(0, -s);
    const rightPad = Math.max(0, Math.min(BEAT_THIS_BORDER_FRAMES, s + BEAT_THIS_CHUNK_FRAMES - T));
    const chunkValid = Math.min(BEAT_THIS_CHUNK_FRAMES, dstR + Math.max(0, srcE - srcS) + rightPad);

    if (srcE > srcS) {
      buf.set(
        spect.subarray(srcS * BEAT_THIS_MEL_BINS, srcE * BEAT_THIS_MEL_BINS),
        dstR * BEAT_THIS_MEL_BINS
      );
    }
    mask.fill(1, 0, chunkValid);

    const spectTensor = new ort.Tensor('float32', buf, [1, BEAT_THIS_CHUNK_FRAMES, BEAT_THIS_MEL_BINS]);
    const maskTensor = new ort.Tensor('float32', mask, [1, BEAT_THIS_CHUNK_FRAMES]);
    let results: ort.InferenceSession.OnnxValueMapType;
    try {
      try {
        results = await beatSession.session.run({ spect: spectTensor, mask: maskTensor });
      } catch (err) {
        if (beatSession.provider === 'wasm' || signal.aborted) throw err;
        // WebGPU shader/pipeline compilation can fail lazily on run (e.g. Firefox Metal).
        console.warn('Beat This! WebGPU run failed, retrying on WASM:', err);
        const old = beatSession;
        beatSession = null;
        await releaseSession(old);
        beatSession = await loadSession(
          MODEL_SPECS.beat_this,
          signal,
          (f, detail) => postProgress(jobId, f < 1 ? 0.05 + 0.25 * f : 0.32, detail),
          false
        );
        if (signal.aborted) throw new Error('Cancelled');
        results = await beatSession.session.run({ spect: spectTensor, mask: maskTensor });
      }
    } finally {
      spectTensor.dispose();
      maskTensor.dispose();
    }

    let bOut: Float32Array;
    let dOut: Float32Array;
    try {
      bOut = (await results.beat.getData()) as Float32Array;
      dOut = (await results.downbeat.getData()) as Float32Array;
      const outS = s + BEAT_THIS_BORDER_FRAMES;
      const validInner = BEAT_THIS_CHUNK_FRAMES - 2 * BEAT_THIS_BORDER_FRAMES;
      for (let k = 0; k < validInner; k++) {
        const dst = outS + k;
        if (dst >= 0 && dst < T) {
          beatLogits[dst] = bOut[BEAT_THIS_BORDER_FRAMES + k];
          downbeatLogits[dst] = dOut[BEAT_THIS_BORDER_FRAMES + k];
        }
      }
    } finally {
      results.beat?.dispose();
      results.downbeat?.dispose();
    }
  }

  return postprocessBeatThis(beatLogits, downbeatLogits);
}

async function runBTC(
  jobId: number,
  mono22k: Float32Array,
  grid: BarGrid | null,
  settings: BTCSettings,
  signal: AbortSignal,
  progressOffset: number,
  progressSpan: number
): Promise<{ chords: ChordMarker[]; key: KeySignature | null }> {
  if (!btcSession) {
    btcSession = await loadSession(MODEL_SPECS.btc, signal, (f, detail) =>
      postProgress(jobId, progressOffset + progressSpan * 0.2 * f, detail)
    );
  }

  postProgress(jobId, progressOffset + progressSpan * 0.25, 'Extracting CQT features…');
  const { frameCount, features, duration } = extractBTCFeatures(mono22k);
  if (frameCount === 0) return { chords: [], key: null };

  const stride = BTC_TIMESTEP / 2;
  const padQuarter = BTC_TIMESTEP / 4;
  const probs = new Float32Array(frameCount * BTC_CLASSES);
  const chunkBuf = new Float32Array(BTC_TIMESTEP * BTC_BINS);

  const starts: number[] = [];
  for (let s = 0; s < frameCount; s += stride) {
    starts.push(s);
    if (s + BTC_TIMESTEP >= frameCount) break;
  }
  if (starts.length === 0) starts.push(0);

  for (let idx = 0; idx < starts.length; idx++) {
    if (signal.aborted) throw new Error('Cancelled');
    const s = starts[idx];
    postProgress(
      jobId,
      progressOffset + progressSpan * (0.3 + 0.65 * (idx / starts.length)),
      `Detecting chords (${idx + 1}/${starts.length})…`
    );

    chunkBuf.fill(0);
    const valid = Math.min(BTC_TIMESTEP, frameCount - s);
    chunkBuf.set(features.subarray(s * BTC_BINS, (s + valid) * BTC_BINS), 0);

    const featTensor = new ort.Tensor('float32', chunkBuf, [1, BTC_TIMESTEP, BTC_BINS]);
    let results: ort.InferenceSession.OnnxValueMapType;
    try {
      try {
        results = await btcSession.session.run({ features: featTensor });
      } catch (err) {
        if (btcSession.provider === 'wasm' || signal.aborted) throw err;
        console.warn('BTC WebGPU run failed, retrying on WASM:', err);
        const old = btcSession;
        btcSession = null;
        await releaseSession(old);
        btcSession = await loadSession(
          MODEL_SPECS.btc,
          signal,
          (f, detail) => postProgress(jobId, progressOffset + progressSpan * 0.2 * f, detail),
          false
        );
        if (signal.aborted) throw new Error('Cancelled');
        results = await btcSession.session.run({ features: featTensor });
      }
    } finally {
      featTensor.dispose();
    }

    try {
      const outData = (await results.probs.getData()) as Float32Array;
      const keepStart = idx === 0 ? 0 : padQuarter;
      const keepEnd = idx === starts.length - 1 ? valid : Math.min(valid, BTC_TIMESTEP - padQuarter);
      for (let f = keepStart; f < keepEnd; f++) {
        const dstFrame = s + f;
        if (dstFrame < frameCount) {
          probs.set(outData.subarray(f * BTC_CLASSES, (f + 1) * BTC_CLASSES), dstFrame * BTC_CLASSES);
        }
      }
    } finally {
      results.probs?.dispose();
    }
  }

  postProgress(jobId, progressOffset + progressSpan * 0.98, 'Decoding chords & key…');
  return decodeBTCProbabilities({ probs, frameCount, duration, grid, settings });
}

self.onmessage = (ev: MessageEvent<AnalysisRequest | { type: 'cancel'; jobId?: number }>) => {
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

  activeJob = activeJob.then(() => runAnalysisJob(req, controller.signal));
};

async function runAnalysisJob(req: AnalysisRequest, signal: AbortSignal): Promise<void> {
  const { jobId, runTempo, runChords, mono, sampleRate, existingGrid, btcSettings } = req;
  const t0 = performance.now();

  try {
    if (signal.aborted) throw new Error('Cancelled');
    postProgress(jobId, 0.02, 'Resampling audio to 22.05 kHz mono…');
    const mono22k = resampleMono(mono, sampleRate, Math.min(BEAT_THIS_SR, BTC_SR));

    let grid = existingGrid;
    if (runTempo) {
      grid = await runBeatThis(jobId, mono22k, signal);
    }

    let chords: ChordMarker[] | null = null;
    let key: KeySignature | null = null;
    if (runChords) {
      const res = await runBTC(
        jobId,
        mono22k,
        grid,
        btcSettings,
        signal,
        runTempo ? 0.55 : 0.05,
        runTempo ? 0.45 : 0.95
      );
      chords = res.chords;
      key = res.key;
    }

    const msg: AnalysisResultMsg = {
      type: 'result',
      jobId,
      grid: runTempo ? grid : null,
      chords,
      key,
      elapsedMs: performance.now() - t0,
    };
    postProgress(jobId, 1, 'Done');
    self.postMessage(msg);
  } catch (err) {
    const msg: AnalysisErrorMsg = {
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
}
