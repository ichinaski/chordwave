# Development

## Setup

You need Node.js 22.19 or later (`.node-version` pins 24). [uv](https://docs.astral.sh/uv/) is only needed if you want to export or mirror the models yourself.

```sh
git clone https://github.com/ichinaski/chordwave.git
cd chordwave
npm install
npm run dev
```

The dev server sets the COOP and COEP headers that make the page `crossOriginIsolated`. ONNX Runtime needs this for `SharedArrayBuffer` to run on multiple threads. In production the same headers come from `public/_headers`.

## Scripts

`npm run dev` starts the dev server. `npm run build` type-checks and builds the production bundle into `dist/`, and `npm run preview` serves that build locally. `npm test` runs the unit tests with Vitest, and `npm run typecheck` runs `tsc --noEmit` on its own.

`npm run e2e` drives the app in a headless browser with Playwright: it imports a song, detects tempo and chords, splits stems and exports a mix. Without arguments it generates a short synthetic WAV. You can pass your own audio file as an argument or through `E2E_AUDIO_PATH`. Useful flags are `--no-split` to skip stem separation, `--6s` for the 6-stem model, `--no-webgpu` to force the CPU path, `--browser=firefox` or `--browser=webkit`, `--preview` to test a production build, and `--url=<origin>` to test a deployed site.

## Models

All models load from the Hugging Face mirror [`ichinaski/chordwave-models`](https://huggingface.co/ichinaski/chordwave-models), pinned to one commit (`MODEL_REV` in `src/ml/modelRegistry.ts`). Each download is checked for its exact size and SHA-256 before it is stored in the browser's Cache Storage. You can see and clear the cache in **Settings → Browser Storage & Model Cache**.

The ONNX Runtime `.wasm` file loads from jsDelivr in production, because it is over Cloudflare's 25 MiB file limit. The dev server serves it from `node_modules`.

### Working offline

To avoid downloading models from Hugging Face, download the pinned revision once, serve it locally and point the app at it. Use the `MODEL_REV` from `src/ml/modelRegistry.ts`, since the app checks each file against that revision's hashes.

```sh
hf download ichinaski/chordwave-models --revision <MODEL_REV> --include "onnx/*" --local-dir .cache/hub
npx serve .cache/hub/onnx --cors -p 5300
VITE_MODEL_BASE_URL=http://localhost:5300 npm run dev
```

### Exporting and mirroring models

This is only needed to publish a new revision of the mirror. Your exports may not be byte-identical to the published ones.

`scripts/export_models.py` exports Beat This! and BTC to ONNX in `.cache/export/`, and `scripts/export_demucs.py` does the same for Demucs. `scripts/mirror_models.py` then assembles the whole mirror, with its manifest, model card and license texts, in `.cache/mirror/`. All of them run with `uv run`.

## Deployment

The site is served from Cloudflare Workers static assets and deploys from `main` through Cloudflare Workers Builds (`npm ci && npm run build`, then `npx wrangler deploy`), using `wrangler.jsonc`. Response headers are set in `public/_headers`, which Vite copies into `dist/`.
