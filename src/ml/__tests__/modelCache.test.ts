import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORRUPTED_MODEL_MESSAGE, fetchModelWithCache, isModelCached, ModelFile } from '../modelCache';

const URL = 'https://example.test/model.onnx';
const DATA = new Uint8Array(Array.from({ length: 1000 }, (_, i) => (i * 7) % 256));
const SHA = createHash('sha256').update(DATA).digest('hex');
const MODEL: ModelFile = { url: URL, bytes: DATA.byteLength, sha256: SHA };

/** A minimal in-memory Cache API. */
class FakeCache {
  store = new Map<string, Uint8Array>();
  async match(url: string) {
    const b = this.store.get(url);
    return b
      ? new Response(b.slice() as Uint8Array<ArrayBuffer>, { headers: { 'content-length': String(b.byteLength) } })
      : undefined;
  }
  async put(url: string, resp: Response) {
    this.store.set(url, new Uint8Array(await resp.arrayBuffer()));
  }
  async delete(url: string) {
    return this.store.delete(url);
  }
}

/** A response that streams `data` in chunks of `chunk` bytes. */
function streamed(data: Uint8Array, chunk = 128): Response {
  let pos = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (pos >= data.byteLength) return ctrl.close();
      ctrl.enqueue(data.slice(pos, pos + chunk));
      pos += chunk;
    },
  });
  return new Response(body);
}

let cache: FakeCache;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  cache = new FakeCache();
  vi.stubGlobal('caches', { open: async () => cache, delete: async () => true });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fetchModelWithCache', () => {
  it('returns and caches a download whose size and hash match', async () => {
    fetchMock.mockResolvedValue(streamed(DATA));
    const progress: number[] = [];
    const out = await fetchModelWithCache(MODEL, (l) => progress.push(l));
    expect(out).toEqual(DATA);
    expect(cache.store.get(URL)).toEqual(DATA);
    expect(progress.at(-1)).toBe(DATA.byteLength);
  });

  it('rejects a download with the wrong hash and caches nothing', async () => {
    const bad = DATA.slice();
    bad[500] ^= 1;
    fetchMock.mockResolvedValue(streamed(bad));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(CORRUPTED_MODEL_MESSAGE);
    expect(cache.store.size).toBe(0);
  });

  it('rejects a truncated download and caches nothing', async () => {
    fetchMock.mockResolvedValue(streamed(DATA.slice(0, 900)));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(CORRUPTED_MODEL_MESSAGE);
    expect(cache.store.size).toBe(0);
  });

  it('rejects a download that is too long', async () => {
    const long = new Uint8Array(DATA.byteLength + 10);
    long.set(DATA);
    fetchMock.mockResolvedValue(streamed(long));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(CORRUPTED_MODEL_MESSAGE);
    expect(cache.store.size).toBe(0);
  });

  it('checks a download without a body stream', async () => {
    fetchMock.mockResolvedValue({ ok: true, body: null, arrayBuffer: async () => DATA.slice().buffer });
    expect(await fetchModelWithCache(MODEL)).toEqual(DATA);
  });

  it('throws on an HTTP error', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 404, statusText: 'Not Found' }));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(/404/);
  });

  it('serves a cache hit of the right size without fetching or hashing', async () => {
    cache.store.set(URL, DATA.slice());
    const digest = vi.spyOn(globalThis.crypto.subtle, 'digest');
    expect(await fetchModelWithCache(MODEL)).toEqual(DATA);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(digest).not.toHaveBeenCalled();
  });

  it('drops a cache hit of the wrong size and downloads again', async () => {
    cache.store.set(URL, DATA.slice(0, 10));
    fetchMock.mockResolvedValue(streamed(DATA));
    expect(await fetchModelWithCache(MODEL)).toEqual(DATA);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(cache.store.get(URL)).toEqual(DATA);
  });

  it('rejects a truncated download by size alone when crypto.subtle is missing', async () => {
    vi.stubGlobal('crypto', {});
    fetchMock.mockResolvedValue(streamed(DATA.slice(0, 900)));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(CORRUPTED_MODEL_MESSAGE);
    expect(cache.store.size).toBe(0);
  });

  it('removes a wrong-size cache entry even when the new download fails', async () => {
    cache.store.set(URL, DATA.slice(0, 10));
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    await expect(fetchModelWithCache(MODEL)).rejects.toThrow(/500/);
    expect(cache.store.size).toBe(0);
  });

  it('stops and caches nothing when the download is aborted', async () => {
    const ctrl = new AbortController();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (++pulls === 3) ctrl.abort();
        if (ctrl.signal.aborted) return c.error(new DOMException('Aborted', 'AbortError'));
        c.enqueue(DATA.slice(0, 100));
      },
    });
    fetchMock.mockResolvedValue(new Response(body));
    await expect(fetchModelWithCache(MODEL, undefined, ctrl.signal)).rejects.toThrow(/Abort/);
    expect(cache.store.size).toBe(0);
  });

  it('checks only the size when crypto.subtle is missing', async () => {
    vi.stubGlobal('crypto', {});
    fetchMock.mockResolvedValue(streamed(DATA));
    const out = await fetchModelWithCache({ ...MODEL, sha256: '0'.repeat(64) });
    expect(out).toEqual(DATA);
  });

  it('works without the Cache API', async () => {
    vi.stubGlobal('caches', undefined);
    fetchMock.mockResolvedValue(streamed(DATA));
    expect(await fetchModelWithCache(MODEL)).toEqual(DATA);
  });
});

describe('isModelCached', () => {
  beforeEach(() => {
    vi.stubGlobal('caches', { open: async () => cache, delete: async () => true });
  });

  it('is true only for an entry of the expected size', async () => {
    expect(await isModelCached(MODEL)).toBe(false);
    cache.store.set(URL, DATA.slice(0, 10));
    expect(await isModelCached(MODEL)).toBe(false);
    cache.store.set(URL, DATA.slice());
    expect(await isModelCached(MODEL)).toBe(true);
  });
});
