import { BarGrid, BTCSettings, ChordMarker, DemucsVariant, KeySignature } from '../model/types';
import type {
  AnalysisErrorMsg,
  AnalysisProgressMsg,
  AnalysisRequest,
  AnalysisResultMsg,
} from './analysisWorker';
import type {
  DemucsErrorMsg,
  DemucsProgressMsg,
  DemucsRequest,
  DemucsResultMsg,
  DemucsStemResult,
} from './demucsWorker';
import { downmixMono } from './fft';

export class MLClient {
  private demucsWorker: Worker | null = null;
  private analysisWorker: Worker | null = null;
  private nextJobId = 1;
  private pendingJobs = new Map<Worker, number>();

  /**
   * With `releaseWorkersAfterJob`, a worker is closed once it has no jobs left, which hands its
   * memory (models, WebAssembly heap) back to the system; the next job starts a fresh worker and
   * reloads the model from the cache. Otherwise workers stay warm for fast repeat runs.
   */
  constructor(private readonly options: { releaseWorkersAfterJob?: boolean } = {}) {}

  /** Counts a job on `worker` until `promise` settles, then closes the worker if allowed and idle. */
  private track<T>(worker: Worker, promise: Promise<T>): Promise<T> {
    this.pendingJobs.set(worker, (this.pendingJobs.get(worker) ?? 0) + 1);
    const settle = () => {
      const left = (this.pendingJobs.get(worker) ?? 1) - 1;
      if (left > 0) {
        this.pendingJobs.set(worker, left);
        return;
      }
      this.pendingJobs.delete(worker);
      if (!this.options.releaseWorkersAfterJob) return;
      worker.terminate();
      if (this.demucsWorker === worker) this.demucsWorker = null;
      if (this.analysisWorker === worker) this.analysisWorker = null;
    };
    promise.then(settle, settle);
    return promise;
  }

  private getDemucsWorker(): Worker {
    if (!this.demucsWorker) {
      this.demucsWorker = new Worker(new URL('./demucsWorker.ts', import.meta.url), {
        type: 'module',
      });
    }
    return this.demucsWorker;
  }

  private getAnalysisWorker(): Worker {
    if (!this.analysisWorker) {
      this.analysisWorker = new Worker(new URL('./analysisWorker.ts', import.meta.url), {
        type: 'module',
      });
    }
    return this.analysisWorker;
  }

  separateStems(params: {
    variant: DemucsVariant;
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    onProgress: (progress: number, detail: string, provider?: 'webgpu' | 'wasm') => void;
  }): {
    promise: Promise<{ stems: DemucsStemResult[]; sampleRate: number; provider: 'webgpu' | 'wasm'; elapsedMs: number }>;
    cancel: () => void;
  } {
    const worker = this.getDemucsWorker();
    const jobId = this.nextJobId++;

    const promise = new Promise<{
      stems: DemucsStemResult[];
      sampleRate: number;
      provider: 'webgpu' | 'wasm';
      elapsedMs: number;
    }>((resolve, reject) => {
      const onMessage = (ev: MessageEvent<DemucsProgressMsg | DemucsResultMsg | DemucsErrorMsg>) => {
        const data = ev.data;
        if (data.jobId !== jobId) return; // ignore stale messages from cancelled/previous jobs
        if (data.type === 'progress') {
          params.onProgress(data.progress, data.detail, data.provider);
        } else if (data.type === 'result') {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          resolve({
            stems: data.stems,
            sampleRate: data.sampleRate,
            provider: data.provider,
            elapsedMs: data.elapsedMs,
          });
        } else if (data.type === 'error') {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          reject(new Error(data.message));
        }
      };
      const onError = (err: ErrorEvent) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(new Error(err.message || 'Stem separation worker error'));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      const leftCopy = new Float32Array(params.left);
      const rightCopy = new Float32Array(params.right);
      const req: DemucsRequest = {
        type: 'separate',
        jobId,
        variant: params.variant,
        left: leftCopy,
        right: rightCopy,
        sampleRate: params.sampleRate,
      };
      worker.postMessage(req, [leftCopy.buffer, rightCopy.buffer]);
    });

    return {
      promise: this.track(worker, promise),
      cancel: () => worker.postMessage({ type: 'cancel', jobId }),
    };
  }

  analyzeAudio(params: {
    runTempo: boolean;
    runChords: boolean;
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    existingGrid: BarGrid | null;
    btcSettings: BTCSettings;
    onProgress: (progress: number, detail: string) => void;
  }): {
    promise: Promise<{
      grid: BarGrid | null;
      chords: ChordMarker[] | null;
      key: KeySignature | null;
      elapsedMs: number;
    }>;
    cancel: () => void;
  } {
    const worker = this.getAnalysisWorker();
    const jobId = this.nextJobId++;

    const promise = new Promise<{
      grid: BarGrid | null;
      chords: ChordMarker[] | null;
      key: KeySignature | null;
      elapsedMs: number;
    }>((resolve, reject) => {
      const onMessage = (
        ev: MessageEvent<AnalysisProgressMsg | AnalysisResultMsg | AnalysisErrorMsg>
      ) => {
        const data = ev.data;
        if (data.jobId !== jobId) return;
        if (data.type === 'progress') {
          params.onProgress(data.progress, data.detail);
        } else if (data.type === 'result') {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          resolve({
            grid: data.grid,
            chords: data.chords,
            key: data.key,
            elapsedMs: data.elapsedMs,
          });
        } else if (data.type === 'error') {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          reject(new Error(data.message));
        }
      };
      const onError = (err: ErrorEvent) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(new Error(err.message || 'Analysis worker error'));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      // The worker only needs mono, so send one channel instead of copies of both
      const mono = downmixMono(params.left, params.right);
      const req: AnalysisRequest = {
        type: 'analyze',
        jobId,
        runTempo: params.runTempo,
        runChords: params.runChords,
        mono,
        sampleRate: params.sampleRate,
        existingGrid: params.existingGrid,
        btcSettings: params.btcSettings,
      };
      worker.postMessage(req, [mono.buffer]);
    });

    return {
      promise: this.track(worker, promise),
      cancel: () => worker.postMessage({ type: 'cancel', jobId }),
    };
  }

  dispose(): void {
    this.pendingJobs.clear();
    this.demucsWorker?.terminate();
    this.analysisWorker?.terminate();
    this.demucsWorker = null;
    this.analysisWorker = null;
  }
}
