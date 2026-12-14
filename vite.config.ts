import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Dev server only: serves ONNX Runtime's files straight from `node_modules`.
 * The `.mjs` loader at `/ort/<version>/` bypasses Vite's module transform, which would
 * otherwise reject `import('/ort/ort-wasm-*.mjs?import')` from Workers. The
 * `.wasm` at `/ort-dev/` (set by `VITE_ORT_WASM_URL` in `.env.development`)
 * keeps development offline. Production builds load the `.wasm` from jsDelivr.
 */
const ORT_VERSION: string = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'node_modules/onnxruntime-web/package.json'), 'utf8')
).version;

function serveOrtRawPlugin(): Plugin {
  const ortDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  const routes: Record<string, { file: string; type: string }> = {
    [`/ort/${ORT_VERSION}/ort-wasm-simd-threaded.asyncify.mjs`]: {
      file: 'ort-wasm-simd-threaded.asyncify.mjs',
      type: 'application/javascript; charset=utf-8',
    },
    '/ort-dev/ort-wasm-simd-threaded.asyncify.wasm': {
      file: 'ort-wasm-simd-threaded.asyncify.wasm',
      type: 'application/wasm',
    },
  };

  return {
    name: 'serve-ort-raw',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const route = routes[(req.url || '').split('?')[0]];
        if (!route) return next();
        res.setHeader('Content-Type', route.type);
        // The `.mjs` also starts ONNX Runtime's thread workers, which need COEP on their own script.
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(path.join(ortDir, route.file))
          .on('error', (err) => {
            server.config.logger.error(`serve-ort-raw: ${err.message}`);
            res.statusCode = 404;
            res.end();
          })
          .pipe(res);
      });
    },
  };
}

/**
 * Prevents Vite from emitting a 28 MB `ort-wasm-*.wasm` copy into
 * `dist/assets/` from dead `if (false)` `new URL(...)` branches inside
 * `onnxruntime-web`. The runtime `.wasm` is loaded from jsDelivr instead.
 */
function dedupeOrtWasmPlugin(): Plugin {
  return {
    name: 'dedupe-ort-wasm',
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/^assets\/ort-wasm-.*\.wasm$/.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [serveOrtRawPlugin(), dedupeOrtWasmPlugin(), react()],
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web', 'signalsmith-stretch'],
  },
  build: {
    // signalsmith-stretch stringifies its own functions to build its AudioWorklet.
    // An older target makes esbuild rewrite class fields into a `__publicField`
    // helper that doesn't exist inside the worklet, so audio playback never starts.
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        donate: path.resolve(__dirname, 'donate/index.html'),
      },
    },
  },
  worker: {
    format: 'es',
  },
});
