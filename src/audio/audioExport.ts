import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { AudioTrackData, SelectionRegion, TrackState } from '../model/types';

export type ExportFormat = 'wav' | 'm4a';

export function isM4AExportSupported(): boolean {
  return typeof globalThis !== 'undefined' && typeof (globalThis as Record<string, unknown>).AudioEncoder === 'function';
}

/** Encodes stereo Float32Array channels into a standard 16-bit PCM WAV Blob. */
export function encodeWav16(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const numFrames = left.length;
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/** Encodes stereo Float32Array channels into an M4A (AAC-LC in MP4) buffer using WebCodecs + mp4-muxer. */
export async function encodeM4A(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  bitrate = 192_000
): Promise<Uint8Array> {
  if (!isM4AExportSupported()) {
    throw new Error('M4A export requires WebCodecs AudioEncoder (supported in Chromium and Safari 16.4+).');
  }

  let encLeft = left;
  let encRight = right;
  let encRate = sampleRate;

  const config: AudioEncoderConfig = {
    codec: 'mp4a.40.2', // AAC-LC
    numberOfChannels: 2,
    sampleRate: encRate,
    bitrate,
  };

  let support = await AudioEncoder.isConfigSupported(config);
  if (!support.supported && encRate !== 48000 && encRate !== 44100) {
    // Resample to 48 kHz for AAC-LC compatibility
    const targetRate = 48000;
    const outLen = Math.ceil((left.length * targetRate) / sampleRate);
    const offline = new OfflineAudioContext(2, outLen, targetRate);
    const buf = offline.createBuffer(2, left.length, sampleRate);
    buf.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buf.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    encLeft = rendered.getChannelData(0);
    encRight = rendered.getChannelData(1);
    encRate = targetRate;
    config.sampleRate = encRate;
    support = await AudioEncoder.isConfigSupported(config);
  }

  if (!support.supported) {
    throw new Error('AAC-LC encoding is not supported by this browser. Please export as WAV instead.');
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    audio: {
      codec: 'aac',
      numberOfChannels: 2,
      sampleRate: encRate,
    },
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      muxer.addAudioChunk(chunk, meta);
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure(config);

  const frameSize = 1024;
  const totalFrames = encLeft.length;
  for (let offset = 0; offset < totalFrames; offset += frameSize) {
    if (encodeError) throw encodeError;
    // Apply backpressure so we don't exhaust memory on long recordings
    while (encoder.encodeQueueSize > 32) {
      await new Promise((r) => setTimeout(r, 4));
      if (encodeError) throw encodeError;
    }

    const count = Math.min(frameSize, totalFrames - offset);
    const planar = new Float32Array(count * 2);
    planar.set(encLeft.subarray(offset, offset + count), 0);
    planar.set(encRight.subarray(offset, offset + count), count);

    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: encRate,
      numberOfFrames: count,
      numberOfChannels: 2,
      timestamp: Math.round((offset / encRate) * 1_000_000),
      data: planar,
    });
    encoder.encode(audioData);
    audioData.close();
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  return new Uint8Array(target.buffer);
}

/**
 * Renders the current mix (respecting Mute, Solo, Volume, Pan, L/R isolation, and per-track 3-band EQ)
 * over the full recording or selected region using OfflineAudioContext.
 */
export async function renderOfflineMix(params: {
  tracks: readonly TrackState[];
  audioMap: ReadonlyMap<string, AudioTrackData>;
  region: SelectionRegion | null;
  sampleRate?: number;
}): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
  const { tracks, audioMap, region } = params;
  const anySolo = tracks.some((t) => t.solo);
  const audible = tracks.filter((t) => (anySolo ? t.solo : !t.muted) && audioMap.has(t.id));

  const firstAudio = audioMap.values().next().value;
  const sampleRate = params.sampleRate ?? firstAudio?.sampleRate ?? 44100;
  const fullDuration = Math.max(0.01, ...tracks.map((t) => t.duration));

  const startSec = region ? Math.max(0, region.start) : 0;
  const endSec = region ? Math.min(fullDuration, region.end) : fullDuration;
  const durSec = Math.max(0.01, endSec - startSec);
  const length = Math.ceil(durSec * sampleRate);

  if (audible.length === 0) {
    return {
      left: new Float32Array(length),
      right: new Float32Array(length),
      sampleRate,
    };
  }

  const offline = new OfflineAudioContext(2, length, sampleRate);

  for (const track of audible) {
    const data = audioMap.get(track.id)!;
    const buf = offline.createBuffer(2, data.left.length, data.sampleRate);
    buf.copyToChannel(data.left as Float32Array<ArrayBuffer>, 0);
    buf.copyToChannel(data.right as Float32Array<ArrayBuffer>, 1);

    const src = offline.createBufferSource();
    src.buffer = buf;

    // L/R channel isolation matrix
    const splitter = offline.createChannelSplitter(2);
    const merger = offline.createChannelMerger(2);
    src.connect(splitter);

    if (track.isolation === 'left') {
      splitter.connect(merger, 0, 0);
      splitter.connect(merger, 0, 1);
    } else if (track.isolation === 'right') {
      splitter.connect(merger, 1, 0);
      splitter.connect(merger, 1, 1);
    } else {
      splitter.connect(merger, 0, 0);
      splitter.connect(merger, 1, 1);
    }

    let tail: AudioNode = merger;

    if (track.eq.enabled) {
      if (track.eq.lowCutHz !== null) {
        const hp = offline.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = track.eq.lowCutHz;
        hp.Q.value = 0.707;
        tail.connect(hp);
        tail = hp;
      }
      if (track.eq.focus !== null && Math.abs(track.eq.focus.gainDb) >= 0.5) {
        const peak = offline.createBiquadFilter();
        peak.type = 'peaking';
        peak.frequency.value = track.eq.focus.frequency;
        peak.gain.value = track.eq.focus.gainDb;
        peak.Q.value = track.eq.focus.q;
        tail.connect(peak);
        tail = peak;
      }
      if (track.eq.highCutHz !== null) {
        const lp = offline.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = track.eq.highCutHz;
        lp.Q.value = 0.707;
        tail.connect(lp);
        tail = lp;
      }
    }

    const panner = offline.createStereoPanner();
    panner.pan.value = track.pan;

    const gain = offline.createGain();
    gain.gain.value = track.volume;

    tail.connect(panner);
    panner.connect(gain);
    gain.connect(offline.destination);

    src.start(0, startSec, durSec);
  }

  const rendered = await offline.startRendering();
  return {
    left: rendered.getChannelData(0),
    right: rendered.getChannelData(1),
    sampleRate: rendered.sampleRate,
  };
}

export function triggerBlobDownload(bytes: Uint8Array, filename: string, mimeType: string): void {
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
