import { describe, expect, it } from 'vitest';
import {
  defaultProjectUI,
  CHORDWAVE_FORMAT_VERSION,
  ChordWaveProjectV1,
  parseChordWaveProjectJson,
} from '../../model/projectFormat';
import { parseChord } from '../../model/chord';
import { defaultEQSettings } from '../../model/types';
import { packChordWaveArchive, unpackChordWaveArchive } from '../chordwaveArchive';

describe('chordwaveArchive & projectFormat', () => {
  const sampleProject: ChordWaveProjectV1 = {
    formatVersion: CHORDWAVE_FORMAT_VERSION,
    id: 'proj-1',
    title: 'Test Tune',
    updatedAt: 1700000000000,
    audio: {
      filename: 'test.wav',
      mimeType: 'audio/wav',
      duration: 12.5,
      sampleRate: 44100,
      embedded: true,
    },
    stems: [],
    timeline: {
      grid: { bpm: 120, beatsPerBar: 4, beats: [{ time: 0, beatInBar: 1, barIndex: 1 }] },
      sections: [{ id: 's1', start: 0, end: 8, name: 'Intro', color: '' }],
      chords: [{ id: 'c1', start: 0, end: 4, chord: parseChord('C6/9/G')!, userEdited: true }],
      key: { tonic: 0, mode: 'major', userSet: true },
    },
    tracks: [
      {
        id: 'original',
        name: 'Test Tune',
        role: 'original',
        color: '#60a5fa',
        height: 266,
        muted: false,
        solo: false,
        volume: 1.0,
        pan: 0,
        isolation: 'stereo',
        eq: defaultEQSettings(),
        duration: 12.5,
        sampleRate: 44100,
      },
    ],
    ui: defaultProjectUI(),
  };

  it('round-trips a .chordwave archive with embedded original audio', async () => {
    const fakeWav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const bytes = await packChordWaveArchive({
      project: sampleProject,
      originalBlob: new Blob([fakeWav], { type: 'audio/wav' }),
      tracks: sampleProject.tracks,
      audioMap: new Map(),
      includeAudio: true,
      includeStems: false,
    });

    const unpacked = await unpackChordWaveArchive(new Blob([bytes.buffer as ArrayBuffer]));
    expect(unpacked.project.title).toBe('Test Tune');
    expect(unpacked.project.audio?.embedded).toBe(true);
    expect(unpacked.project.timeline.chords[0].userEdited).toBe(true);
    expect(unpacked.originalBlob).not.toBeNull();
    const origBytes = new Uint8Array(await unpacked.originalBlob!.arrayBuffer());
    expect(Array.from(origBytes)).toEqual(Array.from(fakeWav));
  });

  it('round-trips an annotation-only .chordwave archive without audio', async () => {
    const bytes = await packChordWaveArchive({
      project: sampleProject,
      originalBlob: new Blob([new Uint8Array([1, 2, 3])]),
      tracks: sampleProject.tracks,
      audioMap: new Map(),
      includeAudio: false,
      includeStems: false,
    });

    const unpacked = await unpackChordWaveArchive(new Blob([bytes.buffer as ArrayBuffer]));
    expect(unpacked.project.audio?.embedded).toBe(false);
    expect(unpacked.originalBlob).toBeNull();
    expect(unpacked.project.timeline.sections[0].name).toBe('Intro');
  });

  it('rejects malformed or unsupported project.json', () => {
    expect(() => parseChordWaveProjectJson('not json')).toThrow();
    expect(() => parseChordWaveProjectJson(JSON.stringify({ formatVersion: 99 }))).toThrow();
  });
});
