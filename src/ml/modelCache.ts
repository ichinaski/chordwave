const CACHE_NAME = 'chordwave-models-v2';
/** Caches from before the model mirror, keyed by URLs that are no longer used. */
const OLD_CACHE_NAMES = ['chordwave-models-v1'];

/** True when the model is cached with the expected size, so loading it won't download. */
export async function isModelCached(model: Pick<ModelFile, 'url' | 'bytes'>): Promise<boolean> {
  const cache = await openCache();
  if (!cache) return false;
  try {
    const match = await cache.match(model.url);
    return Number(match?.headers.get('content-length')) === model.bytes;
  } catch {
    return false;
  }
}

/** What `fetchModelWithCache` needs to know about a model file. */
export interface ModelFile {
  url: string;
  /** Exact size in bytes. */
  bytes: number;
  /** Lowercase hex SHA-256 of the file. */
  sha256: string;
}

/** Progress text for a model download, e.g. "Downloading tempo detector (12.3 / 81.0 MB)…". */
export function downloadDetail(name: string, loaded: number, total: number): string {
  const mb = (n: number) => (n / 1048576).toFixed(1);
  return `Downloading ${name} (${mb(loaded)} / ${mb(total)} MB)…`;
}

export const CORRUPTED_MODEL_MESSAGE = 'Model download was corrupted, try again';

/**
 * Returns the model file, from the Cache API when present, otherwise from the
 * network. A download is checked for its exact size, then its SHA-256, and
 * only then cached; a mismatch throws and caches nothing. A cache hit is
 * checked only for its size, so loading a cached model doesn't pause to hash.
 * Without `crypto.subtle` (plain HTTP other than localhost) only the size is
 * checked.
 */
export async function fetchModelWithCache(
  model: ModelFile,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const { url, bytes: expectedBytes } = model;
  const cache = await openCache();

  if (cache) {
    try {
      const cached = await cache.match(url);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength === expectedBytes) {
          onProgress?.(buf.byteLength, buf.byteLength);
          return new Uint8Array(buf);
        }
        await cache.delete(url);
      }
    } catch {
      // Cache API unavailable or opaque; proceed to network fetch
    }
  }

  const resp = await fetch(url, { mode: 'cors', signal });
  if (!resp.ok) {
    resp.body?.cancel().catch(() => {});
    throw new Error(`Failed to download model (${resp.status} ${resp.statusText}): ${url}`);
  }

  // Written in place as chunks arrive, so the download isn't joined from a chunk list.
  // (Hashing and caching still make short-lived copies.)
  const out = new Uint8Array(expectedBytes);
  let loaded = 0;
  const append = (chunk: Uint8Array) => {
    if (loaded + chunk.byteLength > expectedBytes) throw new Error(CORRUPTED_MODEL_MESSAGE);
    out.set(chunk, loaded);
    loaded += chunk.byteLength;
    onProgress?.(loaded, expectedBytes);
  };

  if (resp.body) {
    const reader = resp.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) append(value);
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err;
    }
  } else {
    append(new Uint8Array(await resp.arrayBuffer()));
  }

  if (loaded !== expectedBytes || !(await hashMatches(out, model.sha256))) {
    console.warn(`Model check failed for ${url}: got ${loaded} bytes, expected ${expectedBytes} and the pinned SHA-256`);
    throw new Error(CORRUPTED_MODEL_MESSAGE);
  }

  if (cache) await saveToCache(cache, url, out);
  return out;
}

let oldCachesDeleted = false;

async function openCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    if (!oldCachesDeleted) {
      oldCachesDeleted = true;
      await Promise.all(OLD_CACHE_NAMES.map((name) => caches.delete(name).catch(() => false)));
    }
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** True when the SHA-256 matches, or when `crypto.subtle` is missing and the hash can't be checked. */
async function hashMatches(data: Uint8Array, expectedHex: string): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return true;
  const digest = new Uint8Array(await subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex === expectedHex.toLowerCase();
}

async function saveToCache(cache: Cache, url: string, bytes: Uint8Array): Promise<void> {
  try {
    const resp = new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
      },
    });
    await cache.put(url, resp);
  } catch {
    // Quota exceeded or private mode — non-fatal
  }
}

export interface CachedModelInfo {
  url: string;
  bytes: number;
}

export async function listCachedModels(): Promise<CachedModelInfo[]> {
  const cache = await openCache();
  if (!cache) return [];
  try {
    const keys = await cache.keys();
    const out: CachedModelInfo[] = [];
    for (const req of keys) {
      const resp = await cache.match(req);
      const len = Number(resp?.headers.get('content-length') || 0);
      out.push({ url: req.url, bytes: len });
    }
    return out;
  } catch {
    return [];
  }
}

export async function clearModelCache(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    // ignore
  }
}
