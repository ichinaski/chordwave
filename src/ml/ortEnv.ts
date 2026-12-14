import * as ort from 'onnxruntime-web/webgpu';

const ORT_WASM_FILE = 'ort-wasm-simd-threaded.asyncify.wasm';

/**
 * Points ONNX Runtime at its WebAssembly files. The small `.mjs` loader is
 * served from our own origin (copied into `public/ort/<version>/` by
 * `scripts/copy-ort.mjs`), so ONNX Runtime's worker threads start from our
 * site. The 28 MB `.wasm` comes from jsDelivr at the exact version of the
 * bundled JavaScript, because it's over Cloudflare's 25 MiB file limit.
 * `VITE_ORT_WASM_URL` overrides the `.wasm` URL (the dev server serves it
 * from `node_modules`).
 */
export function configureOrtWasm(): void {
  ort.env.wasm.wasmPaths = {
    mjs: `/ort/${ort.env.versions.web}/ort-wasm-simd-threaded.asyncify.mjs`,
    wasm:
      (import.meta.env?.VITE_ORT_WASM_URL as string | undefined) ||
      `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/${ORT_WASM_FILE}`,
  };
}
