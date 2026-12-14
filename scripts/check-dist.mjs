#!/usr/bin/env node
/**
 * Checks `dist/` after `vite build`: no file may be over 20 MiB (Cloudflare's
 * static asset limit is 25 MiB), and the ONNX Runtime loader for the installed
 * version must be there, since only production uses the copy in `public/ort/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT_BYTES = 20 * 1024 * 1024;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.resolve(root, process.argv[2] || 'dist');
const fail = (msg) => {
  console.error(`check-dist: ${msg}`);
  process.exit(1);
};

if (!fs.existsSync(distDir)) fail(`${distDir} does not exist; run vite build first`);

const tooBig = [];
let count = 0;
const walk = (dir) => {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file); // follows symlinks
    if (stat.isDirectory()) walk(file);
    else if (stat.isFile()) {
      count++;
      if (stat.size > LIMIT_BYTES) tooBig.push({ file: path.relative(distDir, file), size: stat.size });
    }
  }
};
walk(distDir);

if (tooBig.length > 0) {
  fail(
    `${tooBig.length} file(s) over 20 MiB:\n` +
      tooBig.map(({ file, size }) => `  ${file}  ${(size / 1024 / 1024).toFixed(1)} MiB`).join('\n')
  );
}

const ortVersion = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules', 'onnxruntime-web', 'package.json'), 'utf8')
).version;
const loader = path.join('ort', ortVersion, 'ort-wasm-simd-threaded.asyncify.mjs');
const built = path.join(distDir, loader);
const installed = path.join(root, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.asyncify.mjs');
if (!fs.existsSync(built) || !fs.readFileSync(built).equals(fs.readFileSync(installed))) {
  fail(`${loader} is missing or stale in dist/; run node scripts/copy-ort.mjs and build again`);
}

console.log(`check-dist: ${count} files, all under 20 MiB; ${loader} matches the installed ONNX Runtime`);
