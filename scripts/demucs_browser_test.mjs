#!/usr/bin/env node
/**
 * Browser parity test for the Demucs worker: runs the fixture clip through the
 * real worker (src/ml/demucsWorker.ts) in Chrome and compares each stem with
 * PyTorch's apply_model output. Fails below MIN_SNR_DB.
 *
 *   node scripts/demucs_browser_test.mjs [--wasm]
 *
 * Needs the fixtures from `uv run scripts/export_demucs.py` (default
 * .cache/demucs-fixtures, or DEMUCS_FIXTURES) and the exported models whose
 * hashes are in src/ml/modelRegistry.ts (default .cache/export-demucs, or
 * DEMUCS_MODELS; any export works, the test passes the files' own size and
 * SHA-256 to the worker). Runs WebGPU fp32 for both variants; --wasm adds
 * WASM for the 4-stem model (slow). --only=<variant> limits the runs, e.g.
 * --only=htdemucs_6s.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const MIN_SNR_DB = 40;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.resolve(process.env.DEMUCS_FIXTURES || path.join(ROOT, '.cache/demucs-fixtures'));
const MODELS = path.resolve(process.env.DEMUCS_MODELS || path.join(ROOT, '.cache/export-demucs'));
const VITE_PORT = Number(process.env.E2E_PORT || 5310);
const FILE_PORT = VITE_PORT + 1;

for (const p of [path.join(FIXTURES, 'fixtures.json'), MODELS]) {
  if (!fs.existsSync(p)) {
    console.error(`Missing ${p}; run uv run scripts/export_demucs.py first`);
    process.exit(2);
  }
}
const index = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'fixtures.json'), 'utf8'));

// Serves /fixtures/* and /models/* with CORS, so the COEP page may fetch them.
const files = http.createServer((req, res) => {
  const [, root, name] = (req.url || '').split('?')[0].match(/^\/(fixtures|models)\/([\w.-]+)$/) || [];
  const file = root && path.join(root === 'fixtures' ? FIXTURES : MODELS, name);
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!file || !fs.existsSync(file)) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', fs.statSync(file).size);
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => files.listen(FILE_PORT, r));
const fileBase = `http://localhost:${FILE_PORT}`;

const vite = spawn('npx', ['vite', '--port', String(VITE_PORT), '--strictPort'], {
  cwd: ROOT,
  env: { ...process.env, VITE_MODEL_BASE_URL: `${fileBase}/models` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const runs = [
  ['htdemucs', 'webgpu'],
  ['htdemucs_6s', 'webgpu'],
  ...(process.argv.includes('--wasm') ? [['htdemucs', 'wasm']] : []),
].filter(([v]) => {
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  return !only || only === v;
});

/** The worker's model spec for a file in MODELS, with its actual size and hash. */
function specFor(variant) {
  const name = `${variant}_fp32.onnx`;
  const bytes = fs.readFileSync(path.join(MODELS, name));
  return {
    id: `${variant}_fp32`,
    name: `${variant} fp32 (test)`,
    url: `${fileBase}/models/${name}`,
    bytes: bytes.byteLength,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

let browser;
let failed = false;
try {
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Vite startup timeout')), 30_000);
    vite.on('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`Vite exited early with code ${code}`));
    });
    vite.stdout.on('data', (d) => d.toString().includes(`localhost:${VITE_PORT}`) && (clearTimeout(t), resolve()));
  });
  const opts = { headless: true, args: ['--enable-unsafe-webgpu', '--mute-audio'] };
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  else if (process.platform === 'darwin' && fs.existsSync(mac)) {
    opts.executablePath = mac;
    opts.args.push('--use-angle=metal');
  } else opts.channel = 'chrome';
  browser = await chromium.launch(opts);

  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://localhost:${VITE_PORT}/`);
  for (const [variant, provider] of runs) {
    const ref = index.wholeClip[variant].output;
    const r = await page.evaluate(
      async ({ fileBase, mixFile, refFile, n, variant, provider, spec }) => {
        const f32 = async (name) => new Float32Array(await (await fetch(`${fileBase}/fixtures/${name}`)).arrayBuffer());
        const mix = await f32(mixFile);
        const worker = new Worker('/src/ml/demucsWorker.ts', { type: 'module' });
        const result = await new Promise((resolve, reject) => {
          worker.onmessage = (ev) => {
            if (ev.data.type === 'result') resolve(ev.data);
            if (ev.data.type === 'error') reject(new Error(ev.data.message));
          };
          worker.onerror = (e) => reject(new Error(e.message));
          worker.postMessage({
            type: 'separate',
            jobId: 1,
            variant,
            left: mix.slice(0, n),
            right: mix.slice(n, 2 * n),
            sampleRate: 44100,
            force: { provider, spec },
          });
        });
        worker.terminate();
        const want = await f32(refFile);
        const snr = result.stems.map((stem, s) => {
          let sig = 0;
          let err = 0;
          for (const [c, got] of [stem.left, stem.right].entries()) {
            const base = (2 * s + c) * n;
            for (let i = 0; i < n; i++) {
              const w = want[base + i];
              sig += w * w;
              err += (w - got[i]) ** 2;
            }
          }
          return { name: stem.name, db: 10 * Math.log10(sig / Math.max(err, 1e-30)) };
        });
        return { provider: result.provider, seconds: result.elapsedMs / 1000, timings: result.timings, snr };
      },
      {
        fileBase,
        mixFile: index.clip.mix.file,
        refFile: ref.file,
        n: index.clip.length,
        variant,
        provider,
        spec: specFor(variant),
      }
    );
    const worst = Math.min(...r.snr.map((s) => s.db));
    const ok = worst >= MIN_SNR_DB && r.provider === provider;
    failed ||= !ok;
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${variant} ${provider} fp32: ran on ${r.provider} in ${r.seconds.toFixed(1)} s ` +
        `(per chunk: model ${(r.timings.modelMs / r.timings.chunks).toFixed(0)} ms, CPU ${(r.timings.cpuMs / r.timings.chunks).toFixed(0)} ms), ` +
        r.snr.map((s) => `${s.name} ${s.db.toFixed(1)} dB`).join(', ')
    );
  }
} finally {
  await browser?.close();
  vite.kill('SIGTERM');
  files.close();
}
process.exit(failed ? 1 : 0);
