#!/usr/bin/env node
/**
 * Cross-platform postinstall helper: copies the ONNX Runtime Web loader
 * (`.mjs`) used by `onnxruntime-web/webgpu` into `public/ort/<version>/`. The
 * version in the path keeps a page that is open during a deploy from pairing
 * a new loader with the old `.wasm`. The `.wasm` is
 * not copied: production loads it from jsDelivr and the dev server serves it
 * from `node_modules` (see `src/ml/ortEnv.ts` and `vite.config.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
const version = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'onnxruntime-web', 'package.json'), 'utf8')).version;
const ortRoot = path.join(root, 'public', 'ort');
const dstDir = path.join(ortRoot, version);

const REQUIRED_FILES = ['ort-wasm-simd-threaded.asyncify.mjs'];

fs.rmSync(ortRoot, { recursive: true, force: true });
fs.mkdirSync(dstDir, { recursive: true });

for (const file of REQUIRED_FILES) {
  const from = path.join(srcDir, file);
  const to = path.join(dstDir, file);
  if (!fs.existsSync(from)) {
    throw new Error(`Missing ONNX Runtime runtime asset: ${from}`);
  }
  fs.copyFileSync(from, to);
}

console.log(`Copied ${REQUIRED_FILES.join(', ')} to public/ort/${version}/`);
