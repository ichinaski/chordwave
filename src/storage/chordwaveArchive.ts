import { strFromU8, strToU8, unzipSync, zipSync, Zippable } from 'fflate';
import { encodeM4A, isM4AExportSupported } from '../audio/audioExport';
import {
  ChordWaveProjectV1,
  parseChordWaveProjectJson,
  ProjectStemEntry,
} from '../model/projectFormat';
import { AudioTrackData, TrackState } from '../model/types';

export interface PackChordWaveOptions {
  project: ChordWaveProjectV1;
  originalBlob: Blob | null;
  tracks: readonly TrackState[];
  audioMap: ReadonlyMap<string, AudioTrackData>;
  includeAudio: boolean;
  includeStems: boolean;
  onProgress?: (detail: string) => void;
}

export interface UnpackedChordWaveArchive {
  project: ChordWaveProjectV1;
  originalBlob: Blob | null;
  stemBlobs: Map<string, Blob>; // keyed by trackId
}

function guessExtension(filename: string, mimeType: string): string {
  const m = filename.match(/\.([a-zA-Z0-9]{2,5})$/);
  if (m) return m[1].toLowerCase();
  if (mimeType.includes('mpeg')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('flac')) return 'flac';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'm4a';
}

/**
 * Packs a ChordWave project into a standalone `.chordwave` ZIP archive.
 * Audio files are stored with level 0 (STORE) for instant packing/unpacking.
 */
export async function packChordWaveArchive(opts: PackChordWaveOptions): Promise<Uint8Array> {
  const { project, originalBlob, tracks, audioMap, includeAudio, includeStems, onProgress } = opts;
  const files: Zippable = {};

  const nextProject: ChordWaveProjectV1 = {
    ...project,
    updatedAt: Date.now(),
    audio: project.audio
      ? { ...project.audio, embedded: Boolean(includeAudio && originalBlob) }
      : null,
    stems: [],
  };

  if (includeAudio && originalBlob && nextProject.audio) {
    onProgress?.('Packing original audio…');
    const ext = guessExtension(nextProject.audio.filename, nextProject.audio.mimeType);
    const origBytes = new Uint8Array(await originalBlob.arrayBuffer());
    files[`audio/original.${ext}`] = [origBytes, { level: 0 }];
  }

  if (includeStems && isM4AExportSupported()) {
    const stemTracks = tracks.filter((t) => t.role !== 'original' && audioMap.has(t.id));
    const stemEntries: ProjectStemEntry[] = [];
    for (let i = 0; i < stemTracks.length; i++) {
      const tr = stemTracks[i];
      const data = audioMap.get(tr.id)!;
      onProgress?.(`Encoding stem ${i + 1}/${stemTracks.length} (${tr.name})…`);
      const m4aBytes = await encodeM4A(data.left, data.right, data.sampleRate, 256_000);
      const path = `audio/stems/${tr.role}.m4a`;
      files[path] = [m4aBytes, { level: 0 }];
      stemEntries.push({
        trackId: tr.id,
        role: tr.role,
        filename: path,
        mimeType: 'audio/mp4',
      });
    }
    nextProject.stems = stemEntries;
  }

  onProgress?.('Writing project archive…');
  files['project.json'] = [strToU8(JSON.stringify(nextProject, null, 2)), { level: 6 }];

  return zipSync(files);
}

/**
 * Unpacks a `.chordwave` ZIP archive into project metadata, optional original audio blob,
 * and optional stem audio blobs.
 */
export async function unpackChordWaveArchive(file: Blob): Promise<UnpackedChordWaveArchive> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const unzipped = unzipSync(buf);

  const projBytes = unzipped['project.json'];
  if (!projBytes) {
    throw new Error('Invalid .chordwave file: missing project.json');
  }
  const project = parseChordWaveProjectJson(strFromU8(projBytes));

  let originalBlob: Blob | null = null;
  for (const [name, data] of Object.entries(unzipped)) {
    if (name.startsWith('audio/original.')) {
      const mime = project.audio?.mimeType || 'audio/mp4';
      originalBlob = new Blob([data.slice()], { type: mime });
      break;
    }
  }

  const stemBlobs = new Map<string, Blob>();
  for (const entry of project.stems) {
    const data = unzipped[entry.filename];
    if (data) {
      stemBlobs.set(entry.trackId, new Blob([data.slice()], { type: entry.mimeType || 'audio/mp4' }));
    }
  }

  return { project, originalBlob, stemBlobs };
}

/** Rough estimated `.chordwave` file size in bytes for display in Save dialog. */
export function estimateChordWaveSizeBytes(params: {
  originalBlob: Blob | null;
  includeAudio: boolean;
  includeStems: boolean;
  stemCount: number;
  duration: number;
}): number {
  let bytes = 16 * 1024; // project.json overhead
  if (params.includeAudio && params.originalBlob) {
    bytes += params.originalBlob.size;
  }
  if (params.includeStems && params.stemCount > 0 && params.duration > 0) {
    // ~256 kbps = 32 KB/s per stem
    bytes += Math.round(params.stemCount * params.duration * 32_000);
  }
  return bytes;
}
