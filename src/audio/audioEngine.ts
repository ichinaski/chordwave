import SignalsmithStretch from 'signalsmith-stretch';
import { AudioTrackData, BarGrid, SelectionRegion, TrackState } from '../model/types';

interface StretchNode extends AudioWorkletNode {
  inputTime: number;
  addBuffers(buffers: Float32Array[]): Promise<number>;
  dropBuffers(toSeconds?: number): Promise<{ start: number; end: number } | void>;
  schedule(opts: {
    output?: number;
    active?: boolean;
    input?: number;
    rate?: number;
    semitones?: number;
    loopStart?: number;
    loopEnd?: number;
  }): void;
  start(when?: number): void;
  stop(when?: number): void;
  configure(opts: { preset?: 'default' | 'cheaper'; splitComputation?: boolean }): void;
  setUpdateInterval(seconds: number, cb?: (t: number) => void): void;
}

interface TrackAudioGraph {
  id: string;
  stretch: StretchNode;
  splitter: ChannelSplitterNode;
  llGain: GainNode;
  lrGain: GainNode;
  rlGain: GainNode;
  rrGain: GainNode;
  merger: ChannelMergerNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  panner: StereoPannerNode;
  gain: GainNode;
  active: boolean;
}

/**
 * Multi-track Web Audio playback engine backed by Signalsmith Stretch WASM AudioWorklets.
 * Playhead is anchored to `AudioContext.currentTime` (never drifts when backgrounded) and
 * live speed/pitch/loop updates omit `input` on active nodes to avoid audible jumps.
 */
export class ChordWaveAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf = new Float32Array(256);
  private graphs = new Map<string, TrackAudioGraph>();
  private trackStates = new Map<string, TrackState>();

  // Metronome state
  private metronomeEnabled = false;
  private metronomeGrid: BarGrid | null = null;
  private metronomeGain: GainNode | null = null;
  private metronomeTimer: number | null = null;
  private metronomeScheduledUntilCtx = 0;
  private activeMetronomeOscs = new Set<OscillatorNode>();

  private playing = false;
  private playhead = 0;
  private anchorCtxTime = 0;
  private anchorInputTime = 0;
  private duration = 0;
  private rate = 1.0;
  private semitones = 0;
  private masterVolume = 1.0;
  private masterMuted = false;
  private loopRegion: SelectionRegion | null = null;

  private rafId: number | null = null;
  private onPlayhead: (time: number, isPlaying: boolean) => void;

  constructor(onPlayhead: (time: number, isPlaying: boolean) => void) {
    this.onPlayhead = onPlayhead;
  }

  private async ensureContext(sampleRate?: number): Promise<AudioContext> {
    if (!this.ctx) {
      this.ctx = new AudioContext(sampleRate ? { sampleRate } : undefined);
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterMuted ? 0 : this.masterVolume;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.metronomeGain = this.ctx.createGain();
      this.metronomeGain.gain.value = 0.28;
      this.metronomeGain.connect(this.masterGain);
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  private hasActiveLoop(): boolean {
    return this.loopRegion !== null && this.loopRegion.end - this.loopRegion.start >= 0.05;
  }

  /** Computes exact playhead at an arbitrary AudioContext timestamp `ctxTime` (no drift on rapid updates). */
  private computePlayheadAt(ctxTime: number): number {
    if (!this.playing || !this.ctx) return this.playhead;
    const elapsed = ctxTime - this.anchorCtxTime;
    let pos = this.anchorInputTime + elapsed * this.rate;

    if (this.hasActiveLoop()) {
      const loop = this.loopRegion!;
      if (this.anchorInputTime < loop.end - 0.005 && pos >= loop.end) {
        const span = loop.end - loop.start;
        pos = loop.start + ((pos - loop.start) % span);
      }
    }
    return Math.min(this.duration, Math.max(0, pos));
  }

  /** Computes exact playhead at `AudioContext.currentTime`. */
  private computeCurrentPlayhead(): number {
    if (!this.playing || !this.ctx) return this.playhead;
    return this.computePlayheadAt(Math.max(this.anchorCtxTime, this.ctx.currentTime));
  }

  private resetAnchor(ctxTime: number, inputTime: number): void {
    this.anchorCtxTime = ctxTime;
    this.anchorInputTime = inputTime;
    this.playhead = inputTime;
  }

  async decodeFile(file: Blob): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number; duration: number }> {
    const arrayBuffer = await file.arrayBuffer();
    const ctx = await this.ensureContext();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    // The decoded channels are used as they are, not copied: nothing writes to them or transfers
    // them from this thread, and the AudioBuffer is never played directly. A mono file still gets
    // two separate arrays, because Signalsmith's dropBuffers fails when one array fills both sides.
    const left = audioBuffer.getChannelData(0);
    const right =
      audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : new Float32Array(left);
    return {
      left,
      right,
      sampleRate: audioBuffer.sampleRate,
      duration: audioBuffer.duration,
    };
  }

  async addTrack(state: TrackState, data: AudioTrackData): Promise<void> {
    const ctx = await this.ensureContext();
    this.trackStates.set(state.id, state);
    this.duration = Math.max(this.duration, data.duration);

    if (this.graphs.has(state.id)) {
      this.removeTrack(state.id);
    }

    // Note: numberOfInputs MUST be 1 (the default) because SignalsmithStretch's
    // WasmProcessor reads `inputList[0].length` even in buffer playback mode.
    const stretch = (await (SignalsmithStretch as unknown as (
      ctx: AudioContext,
      opts?: AudioWorkletNodeOptions
    ) => Promise<StretchNode>)(ctx, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })) as StretchNode;

    stretch.configure({ preset: 'default', splitComputation: true });

    let left = data.left;
    let right = data.right;
    if (Math.abs(data.sampleRate - ctx.sampleRate) > 1) {
      const resampled = await this.resampleStereo(data.left, data.right, data.sampleRate, ctx.sampleRate);
      left = resampled.left;
      right = resampled.right;
    }

    await stretch.addBuffers([left, right]);

    const splitter = ctx.createChannelSplitter(2);
    const llGain = ctx.createGain();
    const lrGain = ctx.createGain();
    const rlGain = ctx.createGain();
    const rrGain = ctx.createGain();
    const merger = ctx.createChannelMerger(2);

    // Keep filter types constant (highpass / peaking / lowpass) to prevent type-switch clicks
    // and allpass phase shift across multi-track stems; park inactive cuts outside the audible band.
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'highpass';
    eqLow.frequency.value = 5;
    eqLow.Q.value = 0.707;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.gain.value = 0;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'lowpass';
    eqHigh.frequency.value = ctx.sampleRate * 0.49;
    eqHigh.Q.value = 0.707;

    const panner = ctx.createStereoPanner();
    const gain = ctx.createGain();

    stretch.connect(splitter);
    splitter.connect(llGain, 0);
    splitter.connect(lrGain, 0);
    splitter.connect(rlGain, 1);
    splitter.connect(rrGain, 1);

    llGain.connect(merger, 0, 0);
    rlGain.connect(merger, 0, 0);
    lrGain.connect(merger, 0, 1);
    rrGain.connect(merger, 0, 1);

    merger.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(panner);
    panner.connect(gain);
    gain.connect(this.masterGain!);

    const graph: TrackAudioGraph = {
      id: state.id,
      stretch,
      splitter,
      llGain,
      lrGain,
      rlGain,
      rrGain,
      merger,
      eqLow,
      eqMid,
      eqHigh,
      panner,
      gain,
      active: false,
    };

    this.graphs.set(state.id, graph);
    this.applyAllTrackMix();

    if (this.playing && this.isTrackAudible(state.id)) {
      const t0 = ctx.currentTime + 0.03;
      const targetInput = this.computePlayheadAt(t0);
      this.scheduleGraph(graph, true, targetInput, t0);
    }
  }

  removeTrack(id: string): void {
    const g = this.graphs.get(id);
    if (g) {
      try {
        g.stretch.schedule({ active: false });
        void g.stretch.dropBuffers();
        g.stretch.disconnect();
        g.gain.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.graphs.delete(id);
    }
    this.trackStates.delete(id);
    this.applyAllTrackMix();
  }

  clearAllTracks(): void {
    this.pause();
    for (const id of [...this.graphs.keys()]) {
      this.removeTrack(id);
    }
    this.duration = 0;
    this.playhead = 0;
    this.anchorInputTime = 0;
    this.onPlayhead(0, false);
  }

  updateTrackStates(tracks: readonly TrackState[]): void {
    this.trackStates.clear();
    for (const t of tracks) {
      this.trackStates.set(t.id, t);
    }
    this.applyAllTrackMix();
  }

  private isTrackAudible(id: string): boolean {
    const t = this.trackStates.get(id);
    if (!t) return false;
    let anySolo = false;
    for (const s of this.trackStates.values()) {
      if (s.solo) {
        anySolo = true;
        break;
      }
    }
    return anySolo ? t.solo : !t.muted;
  }

  private applyAllTrackMix(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const nyquistPark = this.ctx.sampleRate * 0.49;

    for (const [id, g] of this.graphs) {
      const t = this.trackStates.get(id);
      if (!t) continue;

      const audible = this.isTrackAudible(id);
      g.gain.gain.setTargetAtTime(audible ? t.volume : 0, now, 0.01);
      g.panner.pan.setTargetAtTime(t.pan, now, 0.01);

      const ll = t.isolation === 'right' ? 0 : 1;
      const lr = t.isolation === 'left' ? 1 : 0;
      const rl = t.isolation === 'right' ? 1 : 0;
      const rr = t.isolation === 'left' ? 0 : 1;
      g.llGain.gain.setTargetAtTime(ll, now, 0.01);
      g.lrGain.gain.setTargetAtTime(lr, now, 0.01);
      g.rlGain.gain.setTargetAtTime(rl, now, 0.01);
      g.rrGain.gain.setTargetAtTime(rr, now, 0.01);

      // Smooth frequency ramps with constant filter types (zero clicks / zero allpass phase shift)
      const eqOn = t.eq.enabled;
      const lowTargetHz = eqOn && t.eq.lowCutHz !== null ? t.eq.lowCutHz : 5;
      g.eqLow.frequency.setTargetAtTime(lowTargetHz, now, 0.015);

      if (eqOn && t.eq.focus !== null && Math.abs(t.eq.focus.gainDb) >= 0.5) {
        g.eqMid.frequency.setTargetAtTime(t.eq.focus.frequency, now, 0.015);
        g.eqMid.gain.setTargetAtTime(t.eq.focus.gainDb, now, 0.015);
        g.eqMid.Q.setTargetAtTime(t.eq.focus.q, now, 0.015);
      } else {
        g.eqMid.gain.setTargetAtTime(0, now, 0.015);
      }

      const highTargetHz = eqOn && t.eq.highCutHz !== null ? t.eq.highCutHz : nyquistPark;
      g.eqHigh.frequency.setTargetAtTime(highTargetHz, now, 0.015);

      if (this.playing) {
        if (audible && !g.active) {
          const t0 = now + 0.02;
          const targetInput = this.computePlayheadAt(t0);
          this.scheduleGraph(g, true, targetInput, t0);
        } else if (!audible && g.active) {
          this.scheduleGraph(g, false, undefined, now + 0.02);
        }
      }
    }
  }

  private scheduleGraph(
    g: TrackAudioGraph,
    active: boolean,
    inputTime: number | undefined,
    outputTime: number
  ): void {
    const loop = this.loopRegion;
    // Logic Pro Cycle behavior: whenever Loop is active, playback always loops within the region
    const useLoop = loop !== null && loop.end - loop.start >= 0.05;
    const opts: Parameters<StretchNode['schedule']>[0] = {
      output: outputTime,
      active,
      rate: this.rate,
      semitones: this.semitones,
      loopStart: useLoop ? loop.start : 0,
      loopEnd: useLoop ? loop.end : 0,
    };
    if (inputTime !== undefined) {
      opts.input = inputTime;
    }
    g.stretch.schedule(opts);
    g.active = active;
  }

  async play(): Promise<void> {
    if (this.graphs.size === 0) return;
    const ctx = await this.ensureContext();
    // Logic Pro Cycle behavior: when Loop is ON, resuming playback always starts at loopRegion.start
    if (this.loopRegion && this.loopRegion.end - this.loopRegion.start >= 0.05) {
      this.playhead = this.loopRegion.start;
    } else if (this.playhead >= this.duration - 0.05) {
      this.playhead = 0;
    }
    const startAt = ctx.currentTime + 0.03;
    this.resetAnchor(startAt, this.playhead);
    this.playing = true;

    for (const [id, g] of this.graphs) {
      if (this.isTrackAudible(id)) {
        this.scheduleGraph(g, true, this.playhead, startAt);
      }
    }
    this.startTicker();
    this.restartMetronomeScheduler();
    this.onPlayhead(this.playhead, true);
  }

  pause(): void {
    if (this.playing) {
      this.playhead = this.computeCurrentPlayhead();
    }
    this.playing = false;
    this.stopTicker();
    this.stopMetronomeScheduler();
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const g of this.graphs.values()) {
        if (g.active) {
          g.stretch.schedule({ output: now, active: false });
          g.active = false;
        }
      }
    }
    this.onPlayhead(this.playhead, false);
  }

  seek(time: number): void {
    let clamped = Math.max(0, Math.min(this.duration, time));
    // Logic Pro Cycle behavior: if playing with an active loop and seeking past loopEnd, wrap to loopStart
    if (this.playing && this.hasActiveLoop() && clamped >= this.loopRegion!.end - 0.005) {
      clamped = this.loopRegion!.start;
    }
    this.playhead = clamped;
    if (this.playing && this.ctx) {
      const t0 = this.ctx.currentTime + 0.02;
      this.resetAnchor(t0, clamped);
      for (const [id, g] of this.graphs) {
        if (this.isTrackAudible(id)) {
          this.scheduleGraph(g, true, clamped, t0);
        }
      }
      this.restartMetronomeScheduler();
    }
    this.onPlayhead(this.playhead, this.playing);
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1.5, vol));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.masterMuted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.01
      );
    }
  }

  setMasterMuted(muted: boolean): void {
    this.masterMuted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.masterMuted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.01
      );
    }
  }

  setRate(rate: number): void {
    const nextRate = Math.max(0.25, Math.min(2.0, rate));
    if (this.playing && this.ctx) {
      const t0 = this.ctx.currentTime + 0.02;
      const posAtT0 = this.computePlayheadAt(t0);
      this.rate = nextRate;
      this.resetAnchor(t0, posAtT0);
      for (const g of this.graphs.values()) {
        if (g.active) {
          this.scheduleGraph(g, true, undefined, t0);
        }
      }
      this.restartMetronomeScheduler();
    } else {
      this.rate = nextRate;
    }
  }

  setSemitones(semitones: number): void {
    // Allow full ±12 semitones + ±50 cents (±12.5 st)
    this.semitones = Math.max(-12.5, Math.min(12.5, semitones));
    if (this.playing && this.ctx) {
      const t0 = this.ctx.currentTime + 0.02;
      for (const g of this.graphs.values()) {
        if (g.active) {
          this.scheduleGraph(g, true, undefined, t0);
        }
      }
    }
  }

  setLoopRegion(region: SelectionRegion | null): void {
    const validLoop = region !== null && region.end - region.start >= 0.05 ? region : null;
    if (this.playing && this.ctx) {
      const t0 = this.ctx.currentTime + 0.02;
      let posAtT0 = this.computePlayheadAt(t0);
      this.loopRegion = validLoop;
      // Logic Pro Cycle behavior: if loop was just enabled/moved and playhead is outside, jump into the loop
      const needJump = validLoop !== null && (posAtT0 < validLoop.start || posAtT0 >= validLoop.end - 0.01);
      if (needJump && validLoop) {
        posAtT0 = validLoop.start;
      }
      this.resetAnchor(t0, posAtT0);
      for (const g of this.graphs.values()) {
        if (g.active) {
          this.scheduleGraph(g, true, needJump ? posAtT0 : undefined, t0);
        }
      }
      this.restartMetronomeScheduler();
    } else {
      this.loopRegion = validLoop;
    }
  }

  setMetronome(enabled: boolean, grid: BarGrid | null): void {
    this.metronomeEnabled = enabled;
    this.metronomeGrid = grid;
    if (this.playing) {
      if (enabled && grid && grid.beats.length > 0) {
        this.restartMetronomeScheduler();
      } else {
        this.stopMetronomeScheduler();
      }
    }
  }

  private cancelScheduledMetronomeClicks(): void {
    for (const osc of this.activeMetronomeOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeMetronomeOscs.clear();
  }

  private stopMetronomeScheduler(): void {
    if (this.metronomeTimer !== null) {
      window.clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
    this.cancelScheduledMetronomeClicks();
  }

  private restartMetronomeScheduler(): void {
    this.stopMetronomeScheduler();
    if (!this.playing || !this.metronomeEnabled || !this.metronomeGrid || !this.ctx) return;
    if (this.metronomeGrid.beats.length === 0) return;

    // Start scheduling from the later of currentTime and anchorCtxTime
    this.metronomeScheduledUntilCtx = Math.max(this.ctx.currentTime, this.anchorCtxTime);
    this.scheduleMetronomeWindow();
    this.metronomeTimer = window.setInterval(() => this.scheduleMetronomeWindow(), 45);
  }

  private scheduleMetronomeWindow(): void {
    if (!this.playing || !this.metronomeEnabled || !this.metronomeGrid || !this.ctx || !this.metronomeGain) {
      return;
    }
    const beats = this.metronomeGrid.beats;
    if (beats.length === 0) return;

    const now = this.ctx.currentTime;
    const lookaheadEnd = now + 0.16;
    const windowStart = Math.max(this.metronomeScheduledUntilCtx, now);
    if (windowStart >= lookaheadEnd) return;

    const rate = this.rate;
    const loop = this.hasActiveLoop() ? this.loopRegion : null;

    const triggerClick = (ctxTime: number, isDownbeat: boolean) => {
      if (!this.ctx || !this.metronomeGain || ctxTime < now - 0.005) return;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isDownbeat ? 1400 : 900, ctxTime);
      env.gain.setValueAtTime(0.0001, ctxTime);
      env.gain.linearRampToValueAtTime(isDownbeat ? 0.9 : 0.55, ctxTime + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, ctxTime + 0.036);
      osc.connect(env);
      env.connect(this.metronomeGain);
      this.activeMetronomeOscs.add(osc);
      osc.onended = () => {
        this.activeMetronomeOscs.delete(osc);
        try {
          osc.disconnect();
          env.disconnect();
        } catch {
          // ignore
        }
      };
      osc.start(ctxTime);
      osc.stop(ctxTime + 0.04);
    };

    const scheduleSegment = (segCtxStart: number, segCtxEnd: number, songStart: number, songEnd: number) => {
      const eps = 1e-4;
      for (let i = 0; i < beats.length; i++) {
        const bt = beats[i];
        if (bt.time < songStart - eps) continue;
        if (bt.time >= songEnd - eps) break;
        const clickCtx = segCtxStart + (bt.time - songStart) / rate;
        if (clickCtx >= segCtxStart - eps && clickCtx < segCtxEnd) {
          triggerClick(clickCtx, bt.beatInBar === 1);
        }
      }
    };

    if (loop && this.anchorInputTime < loop.end - 0.005) {
      let curCtx = windowStart;
      let guard = 0;
      while (curCtx < lookaheadEnd && guard++ < 16) {
        const songPos = this.computePlayheadAt(curCtx);
        const remainingInLoop = Math.max(0.001, loop.end - songPos);
        const timeToWrap = remainingInLoop / rate;
        const segEnd = Math.min(lookaheadEnd, curCtx + timeToWrap);
        const songEnd = Math.min(loop.end, songPos + (segEnd - curCtx) * rate);
        scheduleSegment(curCtx, segEnd, songPos, songEnd);
        curCtx = segEnd + 1e-5;
      }
    } else {
      const songStart = this.computePlayheadAt(windowStart);
      const songEnd = songStart + (lookaheadEnd - windowStart) * rate;
      scheduleSegment(windowStart, lookaheadEnd, songStart, Math.min(this.duration, songEnd));
    }

    this.metronomeScheduledUntilCtx = lookaheadEnd;
  }

  private startTicker(): void {
    this.stopTicker();
    const tick = () => {
      if (!this.playing) return;
      const next = this.computeCurrentPlayhead();
      // Do not auto-pause at song end when an active loop will wrap around
      const loopWillWrap = this.hasActiveLoop() && this.anchorInputTime < this.loopRegion!.end - 0.005;
      if (!loopWillWrap && next >= this.duration - 0.005) {
        this.playhead = this.duration;
        this.pause();
        return;
      }
      this.playhead = next;
      this.onPlayhead(this.playhead, true);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopTicker(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private async resampleStereo(
    left: Float32Array,
    right: Float32Array,
    srcRate: number,
    dstRate: number
  ): Promise<{ left: Float32Array; right: Float32Array }> {
    const outLen = Math.ceil((left.length * dstRate) / srcRate);
    const offline = new OfflineAudioContext(2, outLen, dstRate);
    const buf = offline.createBuffer(2, left.length, srcRate);
    buf.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buf.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return {
      left: rendered.getChannelData(0),
      right: rendered.getChannelData(1),
    };
  }

  /** Returns current peak master output amplitude (0..1+) for diagnostics / E2E verification. */
  getMasterPeak(): number {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserBuf);
    let peak = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const a = Math.abs(this.analyserBuf[i]);
      if (a > peak) peak = a;
    }
    return peak;
  }

  dispose(): void {
    this.clearAllTracks();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
