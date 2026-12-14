import { ChordWaveProjectV1, RecentProjectSummary, toRecentProjectSummary } from '../model/projectFormat';

const DB_NAME = 'chordwave-library-v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BLOBS = 'blobs';
const OPFS_ROOT_DIR = 'chordwave-projects';

let dbPromise: Promise<IDBDatabase> | null = null;
let opfsWritableChecked: boolean | null = null;

function openLibraryDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Checks whether OPFS main-thread `createWritable()` is supported (true in Chromium/Firefox,
 * false in Safari main thread which falls back cleanly to IndexedDB `blobs` store).
 */
async function canUseOpfsWritable(): Promise<boolean> {
  if (opfsWritableChecked !== null) return opfsWritableChecked;
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
      opfsWritableChecked = false;
      return false;
    }
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_ROOT_DIR, { create: true });
    const probe = await dir.getFileHandle('__probe__', { create: true });
    const ok = typeof (probe as unknown as { createWritable?: unknown }).createWritable === 'function';
    await dir.removeEntry('__probe__').catch(() => {});
    opfsWritableChecked = ok;
    return ok;
  } catch {
    opfsWritableChecked = false;
    return false;
  }
}

async function opfsProjectDir(projectId: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle(OPFS_ROOT_DIR, { create });
    return await base.getDirectoryHandle(projectId, { create });
  } catch {
    return null;
  }
}

function blobKey(projectId: string, name: string): string {
  return `${projectId}/${name}`;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // ignore
  }
  return false;
}

export async function saveProjectMetadata(project: ChordWaveProjectV1): Promise<void> {
  const db = await openLibraryDB();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  await idbReq(tx.objectStore(STORE_PROJECTS).put(project));
}

export async function loadProjectMetadata(projectId: string): Promise<ChordWaveProjectV1 | null> {
  const db = await openLibraryDB();
  const tx = db.transaction(STORE_PROJECTS, 'readonly');
  const res = await idbReq(tx.objectStore(STORE_PROJECTS).get(projectId));
  return (res as ChordWaveProjectV1 | undefined) ?? null;
}

export async function listRecentProjects(): Promise<RecentProjectSummary[]> {
  try {
    const db = await openLibraryDB();
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const all = (await idbReq(tx.objectStore(STORE_PROJECTS).getAll())) as ChordWaveProjectV1[];
    return all
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(toRecentProjectSummary);
  } catch {
    return [];
  }
}

export async function saveProjectBlob(projectId: string, name: string, blob: Blob): Promise<void> {
  if (await canUseOpfsWritable()) {
    const dir = await opfsProjectDir(projectId, true);
    if (dir) {
      const fh = await dir.getFileHandle(name, { create: true });
      const writable = await (
        fh as unknown as {
          createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>;
        }
      ).createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    }
  }
  const db = await openLibraryDB();
  const tx = db.transaction(STORE_BLOBS, 'readwrite');
  await idbReq(tx.objectStore(STORE_BLOBS).put(blob, blobKey(projectId, name)));
}

export async function loadProjectBlob(projectId: string, name: string): Promise<Blob | null> {
  if (await canUseOpfsWritable()) {
    const dir = await opfsProjectDir(projectId, false);
    if (dir) {
      try {
        const fh = await dir.getFileHandle(name);
        return await fh.getFile();
      } catch {
        // fall through to IDB check
      }
    }
  }
  try {
    const db = await openLibraryDB();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const res = await idbReq(tx.objectStore(STORE_BLOBS).get(blobKey(projectId, name)));
    return (res as Blob | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function deleteProject(projectId: string): Promise<void> {
  try {
    const db = await openLibraryDB();
    const tx = db.transaction([STORE_PROJECTS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(projectId);
    const blobStore = tx.objectStore(STORE_BLOBS);
    const keys = (await idbReq(blobStore.getAllKeys())) as string[];
    const prefix = `${projectId}/`;
    for (const k of keys) {
      if (typeof k === 'string' && k.startsWith(prefix)) {
        blobStore.delete(k);
      }
    }
  } catch {
    // ignore
  }
  if (await canUseOpfsWritable()) {
    try {
      const root = await navigator.storage.getDirectory();
      const base = await root.getDirectoryHandle(OPFS_ROOT_DIR, { create: false });
      await base.removeEntry(projectId, { recursive: true });
    } catch {
      // ignore if not present
    }
  }
}

export async function clearAllLocalProjects(): Promise<void> {
  const recents = await listRecentProjects();
  for (const r of recents) {
    await deleteProject(r.id);
  }
}

export async function estimateStorageUsage(): Promise<{ usageBytes: number; quotaBytes: number } | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      return {
        usageBytes: est.usage ?? 0,
        quotaBytes: est.quota ?? 0,
      };
    }
  } catch {
    // ignore
  }
  return null;
}
