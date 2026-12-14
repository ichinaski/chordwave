import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createDemucsDsp,
  DEMUCS_HOP,
  DEMUCS_NFFT,
  DEMUCS_SEGMENT_SAMPLES as SEG,
  DEMUCS_SPEC_BINS as BINS,
  DEMUCS_SPEC_FRAMES as FRAMES,
  reflectPadInto,
} from '../demucsDsp';

const PLANE = BINS * FRAMES;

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

/** Music-like test signal: a few partials plus low-passed noise. */
function testSignal(seed: number, length = SEG): Float32Array {
  const rand = rng(seed);
  const out = new Float32Array(length);
  const partials = Array.from({ length: 6 }, () => ({
    f: 60 + (rand() + 0.5) * 4000,
    a: 0.1 * (rand() + 0.5),
    p: rand() * 6,
  }));
  let lp = 0;
  for (let i = 0; i < length; i++) {
    lp = 0.9 * lp + 0.1 * rand();
    let v = lp;
    for (const { f, a, p } of partials) v += a * Math.sin((2 * Math.PI * f * i) / 44100 + p);
    out[i] = v;
  }
  return out;
}

function maxAbs(a: ArrayLike<number>, from = 0, to = a.length): number {
  let m = 0;
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(a[i]));
  return m;
}

/** Largest absolute difference relative to the reference's largest magnitude. */
function relError(actual: ArrayLike<number>, expected: ArrayLike<number>, from = 0, to = expected.length): number {
  expect(actual.length).toBe(expected.length);
  let m = 0;
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(actual[i] - expected[i]));
  return m / maxAbs(expected, from, to);
}

function sameValues(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function snrDb(actual: ArrayLike<number>, expected: ArrayLike<number>, from: number, to: number): number {
  let sig = 0;
  let err = 0;
  for (let i = from; i < to; i++) {
    sig += expected[i] * expected[i];
    err += (actual[i] - expected[i]) ** 2;
  }
  return 10 * Math.log10(sig / err);
}

describe('reflectPadInto', () => {
  it('reflects without repeating the edge sample, like torch', () => {
    const dst = new Float32Array(9);
    reflectPadInto([1, 2, 3, 4], dst, 3, 2);
    expect(Array.from(dst)).toEqual([4, 3, 2, 1, 2, 3, 4, 3, 2]);
  });

  it('throws instead of clamping when a pad is not shorter than the input', () => {
    expect(() => reflectPadInto([1, 2, 3], new Float32Array(6), 3, 0)).toThrow(/shorter/);
    expect(() => reflectPadInto([1, 2, 3], new Float32Array(7), 0, 4)).toThrow(/shorter/);
    expect(() => reflectPadInto([1, 2, 3], new Float32Array(5), 1, 0)).toThrow(/destination/);
  });
});

describe('createDemucsDsp', () => {
  const left = testSignal(1);
  const right = testSignal(2);

  it('writes the mix and a spectrogram that matches a literal STFT', () => {
    const dsp = createDemucsDsp(4);
    const { mix, spec } = dsp.prepare(left, right);
    expect(mix.length).toBe(2 * SEG);
    expect(spec.length).toBe(4 * PLANE);
    expect(sameValues(mix.subarray(0, SEG), left)).toBe(true);
    expect(sameValues(mix.subarray(SEG), right)).toBe(true);

    // `_spec` literally: both reflect pads, STFT frame t + 2, naive DFT, 1/sqrt(N).
    const pad = 1536;
    const padRight = pad + FRAMES * DEMUCS_HOP - SEG;
    const padded = new Float64Array(SEG + pad + padRight);
    reflectPadInto(right, padded, pad, padRight);
    const centered = new Float64Array(padded.length + DEMUCS_NFFT);
    reflectPadInto(padded, centered, DEMUCS_NFFT / 2, DEMUCS_NFFT / 2);
    const N = DEMUCS_NFFT;
    for (const t of [0, 1, 170, FRAMES - 1]) {
      const start = (t + 2) * DEMUCS_HOP;
      for (const k of [0, 1, 37, 500, BINS - 1]) {
        let re = 0;
        let im = 0;
        for (let n = 0; n < N; n++) {
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);
          const a = (-2 * Math.PI * ((k * n) % N)) / N;
          re += centered[start + n] * w * Math.cos(a);
          im += centered[start + n] * w * Math.sin(a);
        }
        re /= Math.sqrt(N);
        im /= Math.sqrt(N);
        const idx = k * FRAMES + t;
        // Channels: L re, L im, R re, R im.
        expect(spec[2 * PLANE + idx]).toBeCloseTo(re, 4);
        expect(spec[3 * PLANE + idx]).toBeCloseTo(im, 4);
      }
    }
  });

  it('reuses its buffers and requires exactly one segment per channel', () => {
    const dsp = createDemucsDsp(4);
    const first = dsp.prepare(left, right);
    const second = dsp.prepare(right, left);
    expect(second.mix).toBe(first.mix);
    expect(second.spec).toBe(first.spec);
    expect(sameValues(second.mix.subarray(0, SEG), right)).toBe(true);
    expect(() => dsp.prepare(left.subarray(0, 1000), right.subarray(0, 1000))).toThrow(/exactly/);
    expect(() => dsp.prepare(new Float32Array(SEG + 1), new Float32Array(SEG + 1))).toThrow(/exactly/);
    expect(() => dsp.prepare(left, right.subarray(1))).toThrow(/exactly/);
  });

  it('reconstructs the input from its own spectrogram away from the edges', () => {
    const dsp = createDemucsDsp(1);
    const { spec } = dsp.prepare(left, right);
    const stemsSpec = spec.slice();
    const outL = new Float32Array(SEG);
    const outR = new Float32Array(SEG);
    dsp.addSpectralStem(stemsSpec, 0, outL, outR);
    // `_ispec` zeroes two frames on each side, so the first 1,536 and the last
    // ~1,450 samples are not reconstructed. The rest only lacks the dropped Nyquist bin, which
    // holds a little of the test signal's noise (about -57 dB); a layout bug would give ~0 dB.
    const from = 2048;
    const to = SEG - 2048;
    expect(snrDb(outL, left, from, to)).toBeGreaterThan(50);
    expect(snrDb(outR, right, from, to)).toBeGreaterThan(50);
  });

  it('adds into the outputs and reads the model output in place', () => {
    const dsp = createDemucsDsp(1);
    const stemsSpec = dsp.prepare(left, right).spec.slice();
    const before = stemsSpec.slice();
    const once = [new Float32Array(SEG), new Float32Array(SEG)];
    dsp.addSpectralStem(stemsSpec, 0, once[0], once[1]);
    const twice = [new Float32Array(SEG).fill(1), new Float32Array(SEG).fill(1)];
    dsp.addSpectralStem(stemsSpec, 0, twice[0], twice[1]);
    expect(sameValues(stemsSpec, before)).toBe(true);
    for (let c = 0; c < 2; c++) {
      expect(maxAbs(once[c])).toBeGreaterThan(0.1);
      for (let i = 0; i < SEG; i += 997) expect(twice[c][i]).toBeCloseTo(once[c][i] + 1, 5);
    }
  });

  it('matches a literal _ispec, edges included', () => {
    // Literal torch.istft as `_ispec` calls it: the Nyquist bin back as zero, two zero frames on each
    // side (340 frames), irfft * sqrt(N), windowed overlap-add divided by the overlap-added squared
    // window over all 340 frames, center trim of N/2, then samples PAD .. PAD + SEG.
    const numStems = 2;
    const stem = 1;
    const ch = 1;
    const N = DEMUCS_NFFT;
    const H = DEMUCS_HOP;
    const pad = (H / 2) * 3;
    const allFrames = FRAMES + 4;
    const rand = rng(1234);
    const stemsSpec = new Float32Array(numStems * 4 * PLANE);
    for (let i = 0; i < stemsSpec.length; i++) stemsSpec[i] = 10 * rand(); // Im of bin 0 too: ignored.
    const dsp = createDemucsDsp(numStems);
    const out = [new Float32Array(SEG), new Float32Array(SEG)];
    dsp.addSpectralStem(stemsSpec, stem, out[0], out[1]);

    const w = (k: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / N);
    const reBase = (stem * 4 + 2 * ch) * PLANE;
    const imBase = reBase + PLANE;
    // One sample of frame f's irfft * sqrt(N), from the definition.
    const frameSample = (f: number, k: number) => {
      const t = f - 2;
      if (t < 0 || t >= FRAMES) return 0; // `_ispec`'s zero frames.
      let acc = stemsSpec[reBase + t]; // bin 0, real part only
      for (let b = 1; b < BINS; b++) {
        const a = (2 * Math.PI * ((b * k) % N)) / N;
        acc += 2 * (stemsSpec[reBase + b * FRAMES + t] * Math.cos(a) - stemsSpec[imBase + b * FRAMES + t] * Math.sin(a));
      }
      return (acc / N) * Math.sqrt(N);
    };
    const literal = (n: number) => {
      const p = n + N / 2 + pad; // center trim, then `_ispec`'s trim
      let num = 0;
      let env = 0;
      for (let f = 0; f < allFrames; f++) {
        const k = p - f * H;
        if (k < 0 || k >= N) continue;
        num += w(k) * frameSample(f, k);
        env += w(k) * w(k);
      }
      return num / env;
    };
    const samples = [0, 1, 2, 511, 1023, 1535, 1536, 2047, 2048, 3583, 170000, SEG - 1453, SEG - 1452, SEG - 2, SEG - 1];
    let scale = 0;
    for (const n of samples) scale = Math.max(scale, Math.abs(literal(n)));
    for (const n of samples) {
      expect(Math.abs(out[ch][n] - literal(n)) / scale).toBeLessThan(1e-5);
    }
  });

  it('handles 6 stems, each from its own place in the output', () => {
    const numStems = 6;
    const dsp = createDemucsDsp(numStems);
    const stemsSpec = new Float32Array(numStems * 4 * PLANE);
    const signals: Float32Array[][] = [];
    for (let s = 0; s < numStems; s++) {
      const l = testSignal(10 + 2 * s);
      const r = testSignal(11 + 2 * s);
      signals.push([l, r]);
      stemsSpec.set(dsp.prepare(l, r).spec, s * 4 * PLANE);
    }
    for (let s = 0; s < numStems; s++) {
      const outL = new Float32Array(SEG);
      const outR = new Float32Array(SEG);
      dsp.addSpectralStem(stemsSpec, s, outL, outR);
      expect(snrDb(outL, signals[s][0], 2048, SEG - 2048)).toBeGreaterThan(50);
      expect(snrDb(outR, signals[s][1], 2048, SEG - 2048)).toBeGreaterThan(50);
    }
    const out = new Float32Array(SEG);
    expect(() => dsp.addSpectralStem(stemsSpec, 6, out, out)).toThrow(/range/);
    expect(() => dsp.addSpectralStem(stemsSpec.subarray(4 * PLANE), 0, out, out)).toThrow(/6 stems/);
    expect(() => dsp.addSpectralStem(stemsSpec, 0, out.subarray(1), out)).toThrow(/outputs/);
  });
});

// ---------------------------------------------------------------------------------------------
// Against PyTorch fixtures from `uv run scripts/export_demucs.py` (not committed; see
// docs/demucs-dsp.md). Looked up in $DEMUCS_FIXTURES, then .cache/demucs-fixtures in this
// checkout, then in the main checkout when this is a git worktree.

function findFixtureDir(): string | null {
  const candidates: string[] = [];
  if (process.env.DEMUCS_FIXTURES) candidates.push(process.env.DEMUCS_FIXTURES);
  candidates.push(join(process.cwd(), '.cache', 'demucs-fixtures'));
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    candidates.push(join(dirname(commonDir), '.cache', 'demucs-fixtures'));
  } catch {
    // Not a git checkout; the other candidates still apply.
  }
  return candidates.find((dir) => existsSync(join(dir, 'fixtures.json'))) ?? null;
}

interface FixtureFile {
  file: string;
  shape: number[];
}
interface FixtureSegment {
  index: number;
  mix: FixtureFile;
  spec: FixtureFile;
  models: Record<string, { stems_spec: FixtureFile; spec_branch: FixtureFile }>;
}

const fixtureDir = findFixtureDir();
if (!fixtureDir) {
  console.info(
    '[demucsDsp.test] Skipping the PyTorch fixture tests: no demucs-fixtures/fixtures.json found ' +
      '(run `uv run scripts/export_demucs.py`, or set DEMUCS_FIXTURES to its output directory).'
  );
}

function readF32(file: FixtureFile): Float32Array {
  const buf = readFileSync(join(fixtureDir as string, file.file));
  const expected = file.shape.reduce((a, b) => a * b, 1);
  expect(buf.byteLength).toBe(expected * 4);
  // Copy, since a Buffer's offset need not be a multiple of 4 (the files are little-endian, like the host).
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

// PyTorch computes in float32; on the export's fixtures the largest difference is about 5e-7 of the
// largest value (SNR about 137 dB), so these bounds leave a margin while still catching any real slip.
describe.skipIf(!fixtureDir)('createDemucsDsp against PyTorch fixtures', () => {
  const manifest = fixtureDir
    ? (JSON.parse(readFileSync(join(fixtureDir, 'fixtures.json'), 'utf8')) as {
        segmentLength: number;
        segments: FixtureSegment[];
        stemOrder: Record<string, string[]>;
      })
    : null;
  const segments = manifest?.segments ?? [];

  it('describes the same layout', () => {
    expect(manifest?.segmentLength).toBe(SEG);
    expect(segments.length).toBeGreaterThan(0);
  });

  for (const seg of segments) {
    it(`prepare matches _magnitude(_spec(mix)) for segment ${seg.index}`, () => {
      const mix = readF32(seg.mix);
      const expected = readF32(seg.spec);
      const dsp = createDemucsDsp(4);
      const ours = dsp.prepare(mix.subarray(0, SEG), mix.subarray(SEG));
      expect(sameValues(ours.mix, mix)).toBe(true);
      expect(relError(ours.spec, expected)).toBeLessThan(2e-6);
      expect(snrDb(ours.spec, expected, 0, expected.length)).toBeGreaterThan(120);
    });

    for (const [model, files] of Object.entries(seg.models)) {
      it(`addSpectralStem matches _ispec(_mask(stems_spec)) for segment ${seg.index}, ${model}`, () => {
        const numStems = manifest?.stemOrder[model]?.length ?? files.stems_spec.shape[1];
        expect(files.stems_spec.shape[1]).toBe(numStems);
        const stemsSpec = readF32(files.stems_spec);
        const expected = readF32(files.spec_branch);
        const dsp = createDemucsDsp(numStems);
        for (let s = 0; s < numStems; s++) {
          const out = [new Float32Array(SEG), new Float32Array(SEG)];
          dsp.addSpectralStem(stemsSpec, s, out[0], out[1]);
          for (let c = 0; c < 2; c++) {
            const ref = expected.subarray((2 * s + c) * SEG, (2 * s + c + 1) * SEG);
            expect(relError(out[c], ref)).toBeLessThan(2e-6);
            expect(snrDb(out[c], ref, 0, SEG)).toBeGreaterThan(120);
          }
        }
      });
    }
  }
});
