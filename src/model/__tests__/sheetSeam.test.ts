import { inflateSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildUniformBarGrid } from '../gridEdit';
import { buildChordSheetUrl, CHORDSHEET_BASE_URL, timelineToSheetDraft } from '../sheetSeam';
import { ChordMarker, KeySignature, SectionMarker } from '../types';

function decodeBase64Url(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

describe('timelineToSheetDraft', () => {
  it('emits Notes with BPM, Key, sections, and respects usesPercent option', () => {
    const grid = buildUniformBarGrid(120, 4, 7.9, 0); // 4 bars (0, 2, 4, 6s)
    const key: KeySignature = { tonic: 0, mode: 'minor', userSet: true }; // Cm (prefers flats)
    const sections: SectionMarker[] = [
      { id: 's1', name: 'Intro', start: 0, end: 8, color: '#3b82f6' },
    ];
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 4, chord: { root: 0, quality: 'minor7' } },
      { id: 'c2', start: 4, end: 6, chord: { root: 5, quality: 'minor7' } },
      { id: 'c3', start: 6, end: 8, chord: { root: 7, quality: 'dominant7' } },
    ];

    const explicit = timelineToSheetDraft({
      title: 'Blue Bossa\nLive',
      key,
      grid,
      sections,
      chords,
      options: { usesPercent: false, usesRepeatSigns: true, barsPerLine: 4 },
    });

    expect(explicit).toBe(
      [
        'Title: Blue Bossa Live',
        'Notes: ♩ = 120',
        'Key: Cm',
        '',
        '[Intro]',
        '| Cm7 | Cm7 | Fm7 | G7 |',
        '',
      ].join('\n')
    );

    const withPercent = timelineToSheetDraft({
      title: 'Blue Bossa',
      key,
      grid,
      sections,
      chords,
      options: { usesPercent: true, usesRepeatSigns: true, barsPerLine: 4 },
    });

    expect(withPercent).toContain('| Cm7 | % | Fm7 | G7 |');
  });

  it('writes repeat signs when usesRepeatSigns is on, and expands when off', () => {
    const grid = buildUniformBarGrid(120, 4, 11.9, 0); // 6 bars (0, 2, 4, 6, 8, 10s)
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 2, chord: { root: 0, quality: 'major' } },
      { id: 'c2', start: 2, end: 4, chord: { root: 7, quality: 'major' } },
      { id: 'c3', start: 4, end: 6, chord: { root: 0, quality: 'major' } },
      { id: 'c4', start: 6, end: 8, chord: { root: 7, quality: 'major' } },
      { id: 'c5', start: 8, end: 10, chord: { root: 0, quality: 'major' } },
      { id: 'c6', start: 10, end: 12, chord: { root: 7, quality: 'major' } },
    ];

    const withRepeats = timelineToSheetDraft({
      title: 'Vamp',
      key: null,
      grid,
      sections: [],
      chords,
      options: { usesRepeatSigns: true },
    });
    expect(withRepeats).toContain('|: C | G :| x3');

    const withoutRepeats = timelineToSheetDraft({
      title: 'Vamp',
      key: null,
      grid,
      sections: [],
      chords,
      options: { usesRepeatSigns: false, barsPerLine: 6 },
    });
    expect(withoutRepeats).toContain('| C | G | C | G | C | G |');
  });

  it('splits bars evenly (C G) or with beat slashes (C / / G)', () => {
    const grid = buildUniformBarGrid(120, 4, 3.9, 0); // 2 bars (0..2, 2..4; 0.5s/beat)
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 1.0, chord: { root: 0, quality: 'major' } },
      { id: 'c2', start: 1.0, end: 2.0, chord: { root: 7, quality: 'major' } },
      { id: 'c3', start: 2.0, end: 3.5, chord: { root: 9, quality: 'minor' } },
      { id: 'c4', start: 3.5, end: 4.0, chord: { root: 5, quality: 'major' } },
    ];

    const text = timelineToSheetDraft({
      title: 'Splits',
      key: null,
      grid,
      sections: [],
      chords,
    });
    expect(text).toContain('| C G | Am / / F |');
  });

  it('prefixes first bar with 6/8 when meter is 6/8', () => {
    const grid = buildUniformBarGrid(120, 6, 8.9, 3); // barIndex 0 at 0s, barIndex 1 at 3s, barIndex 2 at 6s
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 3, chord: { root: 9, quality: 'minor' } },
      { id: 'c2', start: 3, end: 6, chord: { root: 2, quality: 'minor' } },
      { id: 'c3', start: 6, end: 9, chord: { root: 4, quality: 'dominant7' } },
    ];

    const text = timelineToSheetDraft({
      title: 'Waltz',
      key: null,
      grid,
      sections: [],
      chords,
    });

    expect(text).toContain('| 6/8 Am | Dm | E7 |');
  });

  it('respects barsPerLine and preserves sections when there is no bar grid', () => {
    const sections: SectionMarker[] = [
      { id: 's1', name: 'Intro', start: 0, end: 4, color: '#3b82f6' },
      { id: 's2', name: 'Verse', start: 4, end: null, color: '#22c55e' },
    ];
    const chords: ChordMarker[] = [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      id: `c${i}`,
      start: i * 2,
      end: (i + 1) * 2,
      chord: { root: 0, quality: 'major' },
    }));

    const text = timelineToSheetDraft({
      title: 'Sketch',
      key: null,
      grid: null,
      sections,
      chords,
      options: { barsPerLine: 6 },
    });

    expect(text).toBe(
      [
        'Title: Sketch',
        '',
        '[Intro]',
        '| C | C |',
        '',
        '[Verse]',
        '| C | C | C | C | C |',
        '',
      ].join('\n')
    );
  });

  it('keeps the final beat filled when the last chord ends slightly before gridEnd and normalizes bass null/undefined', () => {
    const grid = buildUniformBarGrid(120, 4, 7.9, 0); // 4 bars, gridEnd = 8.0s
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 1.0, chord: { root: 0, quality: 'major' } }, // bass: undefined
      { id: 'c2', start: 1.0, end: 2.0, chord: { root: 0, quality: 'major', bass: null } }, // bass: null
      { id: 'c3', start: 2.0, end: 6.0, chord: { root: 5, quality: 'major' } },
      { id: 'c4', start: 6.0, end: 7.9, chord: { root: 7, quality: 'dominant7' } }, // ends 0.1s before gridEnd
    ];

    const text = timelineToSheetDraft({
      title: 'FinalBeat',
      key: null,
      grid,
      sections: [],
      chords,
    });

    expect(text).toContain('| C | F | F | G7 |');
  });

  it('merges adjacent repeat signs with :||:', () => {
    const grid = buildUniformBarGrid(120, 4, 15.9, 0); // 8 bars
    const chords: ChordMarker[] = [
      { id: 'c1', start: 0, end: 2, chord: { root: 0, quality: 'major' } },
      { id: 'c2', start: 2, end: 4, chord: { root: 7, quality: 'major' } },
      { id: 'c3', start: 4, end: 6, chord: { root: 0, quality: 'major' } },
      { id: 'c4', start: 6, end: 8, chord: { root: 7, quality: 'major' } },
      { id: 'c5', start: 8, end: 10, chord: { root: 9, quality: 'minor' } },
      { id: 'c6', start: 10, end: 12, chord: { root: 5, quality: 'major' } },
      { id: 'c7', start: 12, end: 14, chord: { root: 9, quality: 'minor' } },
      { id: 'c8', start: 14, end: 16, chord: { root: 5, quality: 'major' } },
    ];

    const text = timelineToSheetDraft({
      title: 'Merged',
      key: null,
      grid,
      sections: [],
      chords,
      options: { usesRepeatSigns: true, barsPerLine: 4 },
    });

    expect(text).toContain('|: C | G :||: Am | F :|');
  });
});

describe('buildChordSheetUrl', () => {
  it('round-trips UTF-8 text via deflate-raw base64url hash', () => {
    const sample = 'Title: Blue Bossa\nNotes: ♩ = 140\nKey: Cm\n\n[A]\n| Cm7 | Fm7 | Dm7b5 | G7 |\n';
    const url = buildChordSheetUrl(sample);
    expect(url.startsWith(`${CHORDSHEET_BASE_URL}#s=1.`)).toBe(true);

    const encoded = url.slice(`${CHORDSHEET_BASE_URL}#s=1.`.length);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = strFromU8(inflateSync(decodeBase64Url(encoded)));
    expect(decoded).toBe(sample);
  });
});
