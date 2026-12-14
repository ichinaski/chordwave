import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const positionalArgs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const RUN_SPLIT = !process.argv.includes('--no-split');
const USE_6S = process.argv.includes('--6s');
const NO_WEBGPU = process.argv.includes('--no-webgpu');
const browserArg = process.argv.find((a) => a.startsWith('--browser='));
const BROWSER_NAME = browserArg ? browserArg.slice('--browser='.length) : 'chromium';
if (!['chromium', 'firefox', 'webkit'].includes(BROWSER_NAME)) {
  console.error(`Unsupported --browser=${BROWSER_NAME} (use chromium, firefox, or webkit)`);
  process.exit(2);
}
// --preview: build for production and test `vite preview` instead of the dev server.
// --url=<origin>: test an already deployed site (e.g. production) and start no server.
const PREVIEW = process.argv.includes('--preview');
const PORT = Number(process.env.E2E_PORT || 5199);
const urlArg = process.argv.find((a) => a === '--url' || a.startsWith('--url='));
const REMOTE_URL = urlArg?.slice('--url='.length) || '';
if (urlArg && !/^https?:\/\/\S+$/.test(REMOTE_URL)) {
  console.error('Usage: --url=https://host (with "=" and a full http(s) URL)');
  process.exit(2);
}
const PRODUCTION = PREVIEW || Boolean(REMOTE_URL);
const BASE_URL = REMOTE_URL || `http://localhost:${PORT}`;

/** Generates a 16-second 120 BPM rhythmic chordal stereo WAV fixture when no audio file is supplied. */
function createSyntheticFixtureWav() {
  const sr = 44100;
  const dur = 16;
  const n = sr * dur;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);

  // 4-bar progression at 120 BPM (2s/bar): C major, G major, A minor, F major
  const chords = [
    [261.63, 329.63, 392.0],
    [196.0, 246.94, 293.66],
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const beatPhase = (t * 2) % 1; // 120 BPM = 2 beats/s
    const kick = Math.exp(-beatPhase * 22) * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-beatPhase * 35)) * beatPhase);
    const barIdx = Math.floor(t / 2) % chords.length;
    const notes = chords[barIdx];
    const pad =
      0.16 *
      (Math.sin(2 * Math.PI * notes[0] * t) +
        Math.sin(2 * Math.PI * notes[1] * t) +
        Math.sin(2 * Math.PI * notes[2] * t));
    const sampleL = Math.max(-0.95, Math.min(0.95, 0.35 * kick + pad));
    const sampleR = Math.max(-0.95, Math.min(0.95, 0.35 * kick + pad * 0.92));
    buf.writeInt16LE(Math.round(sampleL * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(sampleR * 32767), 44 + i * 4 + 2);
  }
  const tmpPath = path.join(os.tmpdir(), `chordwave-e2e-fixture-${process.pid}.wav`);
  fs.writeFileSync(tmpPath, buf);
  return tmpPath;
}

const providedSong = positionalArgs[0] || process.env.E2E_AUDIO_PATH || '';
const generatedFixture = providedSong ? null : createSyntheticFixtureWav();
const SONG_PATH = providedSong || generatedFixture;

const viteBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
if (PREVIEW && !REMOTE_URL) {
  console.log('0) Building for production...');
  await new Promise((resolve, reject) => {
    const build = spawn(viteBin, ['vite', 'build'], { cwd: ROOT_DIR, stdio: 'inherit' });
    build.on('error', reject);
    build.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`vite build exited with ${code}`))));
  }).catch((err) => {
    if (generatedFixture) fs.rmSync(generatedFixture, { force: true });
    throw err;
  });
}
const viteArgs = PREVIEW ? ['vite', 'preview'] : ['vite'];
const vite = REMOTE_URL
  ? null
  : spawn(viteBin, [...viteArgs, '--port', String(PORT), '--strictPort'], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

if (vite) await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Vite startup timeout')), 20000);
  vite.stdout.on('data', (d) => {
    if (d.toString().includes(`localhost:${PORT}`)) {
      clearTimeout(timer);
      resolve();
    }
  });
  vite.stderr.on('data', (d) => process.stderr.write('[vite] ' + d.toString()));
});

let browser;
if (BROWSER_NAME === 'chromium') {
  const launchOpts = {
    headless: true,
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      ...(NO_WEBGPU ? ['--disable-webgpu'] : ['--enable-unsafe-webgpu']),
    ],
  };

  // Extra Chrome flags, space-separated, e.g. E2E_CHROME_ARGS='--host-resolver-rules=MAP example.com 1.2.3.4'.
  if (process.env.E2E_CHROME_ARGS) launchOpts.args.push(...process.env.E2E_CHROME_ARGS.trim().split(/\s+(?=--)/));

  if (process.env.CHROME_PATH) {
    launchOpts.executablePath = process.env.CHROME_PATH;
  } else if (process.platform === 'darwin' && fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) {
    launchOpts.executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    launchOpts.args.push('--use-angle=metal');
  } else {
    launchOpts.channel = 'chrome';
  }
  browser = await chromium.launch(launchOpts);
} else if (BROWSER_NAME === 'firefox') {
  browser = await firefox.launch({
    headless: true,
    firefoxUserPrefs: {
      'media.volume_scale': '0.0',
      'media.autoplay.default': 0,
    },
  });
} else {
  browser = await webkit.launch({ headless: true });
}
console.log(`Browser: ${BROWSER_NAME} (${browser.version()})`);
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
// Every ONNX Runtime `.wasm` request, including those made from Workers.
const ortWasmRequests = [];
context.on('request', (req) => {
  if (/ort-wasm-.*\.wasm(\?|$)/.test(req.url())) ortWasmRequests.push(req.url());
});
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.type() === 'warning') {
    console.log(`[browser:${msg.type()}]`, msg.text());
  }
});
page.on('pageerror', (err) => console.log('[pageerror]', err.message));

function checkOrtWasmRequests() {
  if (ortWasmRequests.length === 0) throw new Error('No ONNX Runtime .wasm request was seen');
  if (PRODUCTION && !ortWasmRequests.every((u) => u.startsWith('https://cdn.jsdelivr.net/npm/onnxruntime-web@'))) {
    throw new Error(`ONNX Runtime .wasm not loaded from jsDelivr: ${ortWasmRequests.join(', ')}`);
  }
  console.log(`   PASS: ONNX Runtime .wasm from ${[...new Set(ortWasmRequests)].join(', ')}`);
}

async function measurePeak(ms = 1200) {
  return page.evaluate(async (durationMs) => {
    const eng = window.__chordwaveEngine;
    let maxPeak = 0;
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      const p = eng?.getMasterPeak?.() ?? 0;
      if (p > maxPeak) maxPeak = p;
      await new Promise((r) => setTimeout(r, 40));
    }
    return maxPeak;
  }, ms);
}

try {
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  const isolated = await page.evaluate(() => window.crossOriginIsolated);
  if (!isolated) throw new Error('Page is not crossOriginIsolated (COOP/COEP headers missing)');
  console.log('0) PASS: crossOriginIsolated');
  console.log('1) Importing:', SONG_PATH);
  await page.locator('input[type="file"]').first().setInputFiles(SONG_PATH);
  await page.waitForSelector('.waveform-row', { timeout: 30000 });

  console.log('2) Waiting for auto Beat This! tempo & bar grid...');
  const tBeat = Date.now();
  await page.waitForFunction(
    () => {
      const pill = document.querySelector('.musical-pill')?.textContent || '';
      return /\d+\s*BPM/.test(pill) && !document.querySelector('.job-banner');
    },
    null,
    { timeout: 120_000 }
  );
  const pillText = (await page.locator('.musical-pill').textContent())?.trim();
  console.log(`   PASS: Auto Beat This! finished in ${((Date.now() - tBeat) / 1000).toFixed(1)}s | Pill: ${pillText}`);
  checkOrtWasmRequests();

  console.log('3) Testing global Space playback + focused button immunity...');
  await page.evaluate(() => window.__chordwaveEngine.seek(2));
  await page.locator('button[title="Settings"]').focus();
  await page.keyboard.press('Space');
  const peak = await measurePeak(1200);
  const settingsOpened = await page.locator('.modal-card h3', { hasText: 'Settings' }).count();
  await page.keyboard.press('Space');
  if (settingsOpened > 0) throw new Error('Space hijacked by focused Settings button!');
  if (peak < 0.01) throw new Error(`Playback via Space produced silence! peak=${peak}`);
  console.log(`   PASS: Space toggled Play/Pause with MasterPeak=${peak.toFixed(4)}`);

  console.log('4) Testing Key popover + L/R channel isolation + PanKnob...');
  await page.locator('button[title="Edit recording key"]').click();
  await page.locator('.popover-card button', { hasText: /^A$/ }).click();
  await page.locator('.popover-card button', { hasText: 'Done' }).click();
  const updatedPill = (await page.locator('.musical-pill').textContent())?.trim();
  if (!updatedPill?.includes('A')) throw new Error(`Key update failed: ${updatedPill}`);

  const lBtn = page.locator('.track-header .lit-btn', { hasText: 'L' }).first();
  await lBtn.click();
  if (!(await lBtn.evaluate((e) => e.classList.contains('lit-iso')))) {
    throw new Error('Expected L lit when isolated!');
  }
  await lBtn.click();
  if ((await page.locator('.pan-knob').count()) < 1) throw new Error('PanKnob missing!');
  console.log(`   PASS: Pill=${updatedPill}, L/R & PanKnob verified`);

  console.log('5) Testing drag-to-select region + auto-loop...');
  const wfBox = await page.locator('.waveform-row').first().boundingBox();
  if (!wfBox) throw new Error('No waveform box');
  await page.mouse.move(wfBox.x + 80, wfBox.y + 30);
  await page.mouse.down();
  await page.mouse.move(wfBox.x + 240, wfBox.y + 30, { steps: 6 });
  await page.mouse.up();
  if ((await page.locator('.region-overlay.looping').count()) < 1) {
    throw new Error('Drag selection did not auto-enable Loop!');
  }
  await page.keyboard.press('Escape');
  console.log('   PASS: Drag-select created region and auto-enabled Loop');

  console.log('6) Testing Analyze Chords...');
  const tChords = Date.now();
  await page.locator('button[title="Analyze Tempo, Beats, Chords & Key"]').click();
  await page.locator('.modal-card button.btn-primary').click();
  await page.waitForFunction(
    () => {
      const banners = [...document.querySelectorAll('.job-banner')];
      if (banners.some((b) => b.textContent?.includes('failed'))) return true;
      return banners.length === 0 && document.querySelectorAll('.chords-row .marker-pill').length > 0;
    },
    null,
    { timeout: 180_000 }
  );
  const chordCount = await page.locator('.chords-row .marker-pill').count();
  if (chordCount === 0) throw new Error('Chord analysis failed or detected 0 chords');
  console.log(`   PASS: Detected ${chordCount} chords in ${((Date.now() - tChords) / 1000).toFixed(1)}s`);

  if (RUN_SPLIT) {
    console.log(`7) Testing Split Stems (${USE_6S ? '6 Stems' : '4 Stems'})...`);
    const tSplit = Date.now();
    await page.locator('button[title="Split into Stems"]').click();
    if (USE_6S) await page.locator('.modal-card .radio-card').nth(1).click();
    await page.locator('.modal-card button.btn-primary').click();
    const expectedTracks = USE_6S ? 7 : 5;
    await page.waitForFunction(
      (n) => {
        const banners = [...document.querySelectorAll('.job-banner')];
        if (banners.some((b) => b.textContent?.includes('failed'))) return true;
        return document.querySelectorAll('.track-header').length >= n;
      },
      expectedTracks,
      { timeout: 300_000 }
    );
    const trackNames = await page.locator('.track-name').allTextContents();
    if (trackNames.length < expectedTracks) {
      throw new Error(`Stem split failed: expected ${expectedTracks} tracks, got ${trackNames.length}`);
    }
    console.log(`   PASS: Split completed in ${((Date.now() - tSplit) / 1000).toFixed(1)}s | Tracks: ${trackNames.join(', ')}`);
  }

  console.log('8) Testing Graphical EQ & WAV Export...');
  await page.locator('.track-header .eq-btn').first().click();
  if ((await page.locator('.popover-card svg').count()) < 1) throw new Error('Graphical EQ SVG missing!');
  await page.keyboard.press('Escape');

  await page.locator('button[title="Export Audio Mix or Region (WAV / M4A)"]').click();
  await page.locator('.modal-card select').nth(1).selectOption('wav');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('.modal-card button.btn-primary').click(),
  ]);
  console.log(`   PASS: Exported ${download.suggestedFilename()}`);
  checkOrtWasmRequests(); // again, now covering the Demucs worker
  console.log('ALL E2E CHECKS PASSED!');
} catch (err) {
  const shot = path.join(os.tmpdir(), `chordwave-e2e-failure-${process.pid}.png`);
  await page.screenshot({ path: shot, timeout: 5000 }).catch(() => {});
  const banners = await page.locator('.job-banner').allTextContents().catch(() => []);
  console.log(`[e2e] failure screenshot: ${shot}; banners: ${JSON.stringify(banners)}`);
  throw err;
} finally {
  await browser.close();
  vite?.kill('SIGTERM');
  if (generatedFixture) {
    fs.rmSync(generatedFixture, { force: true });
  }
}
