import { triggerBlobDownload } from '../audio/audioExport';

export interface FilePickerHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: Blob | BufferSource): Promise<void>;
    close(): Promise<void>;
  }>;
}

interface FSWindow extends Window {
  showSaveFilePicker?: (opts?: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FilePickerHandle>;
  showOpenFilePicker?: (opts?: {
    multiple?: boolean;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FilePickerHandle[]>;
}

export function supportsNativeFileSave(): boolean {
  return typeof window !== 'undefined' && typeof (window as FSWindow).showSaveFilePicker === 'function';
}

export function supportsNativeFileOpen(): boolean {
  return typeof window !== 'undefined' && typeof (window as FSWindow).showOpenFilePicker === 'function';
}

/** Writes `.chordwave` bytes directly to an existing `FileSystemFileHandle` in place. */
export async function writeBytesToHandle(handle: FilePickerHandle, bytes: Uint8Array): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(bytes.slice());
  await writable.close();
}

/**
 * Prompts the user to save a `.chordwave` file.
 * Uses File System Access API on Chromium (returning a reusable handle for `⌘S`),
 * or triggers a standard browser download fallback on Safari/Firefox.
 */
export async function saveChordWaveWithPicker(
  suggestedTitle: string,
  bytes: Uint8Array
): Promise<{ handle: FilePickerHandle | null; cancelled: boolean }> {
  const safeBase = (suggestedTitle || 'untitled').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'untitled';
  const filename = safeBase.endsWith('.chordwave') ? safeBase : `${safeBase}.chordwave`;

  const fsWin = window as FSWindow;
  if (typeof fsWin.showSaveFilePicker === 'function') {
    try {
      const handle = await fsWin.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: 'ChordWave Project',
            accept: { 'application/octet-stream': ['.chordwave'] },
          },
        ],
      });
      await writeBytesToHandle(handle, bytes);
      return { handle, cancelled: false };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { handle: null, cancelled: true };
      }
      throw err;
    }
  }

  triggerBlobDownload(bytes, filename, 'application/octet-stream');
  return { handle: null, cancelled: false };
}

export const AUDIO_EXTENSIONS = ['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.aac', '.opus', '.aiff', '.aif', '.webm'];

/** iOS/iPadOS (including iPadOS reporting as Mac). */
export const IS_IOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/**
 * `accept` values for the fallback `<input type="file">`. The iOS Files picker greys out files that
 * should match (mp3 and flac under `audio/*`, everything under an unknown extension like `.chordwave`),
 * so iOS gets no filter and a wrong file is reported when it fails to decode.
 */
export const AUDIO_INPUT_ACCEPT = IS_IOS ? undefined : ['audio/*', ...AUDIO_EXTENSIONS].join(',');
export const PROJECT_INPUT_ACCEPT = IS_IOS ? undefined : '.chordwave';

/** Opens an audio file or a `.chordwave` project via File System Access API when supported.
 * Returns `null` when unavailable or unsupported so callers can fall back to `<input type="file">`. */
export async function openFileWithPicker(kind: 'audio' | 'project'): Promise<{
  file: File;
  handle: FilePickerHandle;
  cancelled: false;
} | {
  cancelled: true;
} | null> {
  const fsWin = window as FSWindow;
  if (typeof fsWin.showOpenFilePicker !== 'function') return null;
  try {
    const [handle] = await fsWin.showOpenFilePicker({
      multiple: false,
      types: [
        kind === 'audio'
          ? { description: 'Audio', accept: { 'audio/*': AUDIO_EXTENSIONS } }
          : { description: 'ChordWave Project', accept: { 'application/octet-stream': ['.chordwave'] } },
      ],
    });
    if (!handle) return { cancelled: true };
    const file = await handle.getFile();
    return { file, handle, cancelled: false };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { cancelled: true };
    }
    return null;
  }
}
