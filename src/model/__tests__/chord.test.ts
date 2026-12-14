import { describe, expect, it } from 'vitest';
import {
  btcClassToChord,
  chordPitchClasses,
  foldQualityForVocabulary,
  formatChord,
  isDiminishedFamilyQuality,
  isMinorFamilyQuality,
  parseChord,
  transposeChord,
} from '../chord';

describe('chord grammar', () => {
  it('parses and formats common chords including slash chords and N.C.', () => {
    expect(formatChord(parseChord('Cmaj7')!)).toBe('Cmaj7');
    expect(formatChord(parseChord('F#m7b5')!)).toBe('F#m7b5');
    expect(formatChord(parseChord('Bb7/D')!, true)).toBe('Bb7/D');
    expect(formatChord(parseChord('N.C.')!)).toBe('N.C.');
    expect(parseChord('notachord')).toBeNull();
  });

  it('transposes chords and bass notes cleanly', () => {
    const c = parseChord('C/E')!;
    const transposed = transposeChord(c, 2);
    expect(formatChord(transposed)).toBe('D/F#');
  });

  it('maps BTC 170 classes and folds vocabularies accurately', () => {
    // Class 0 = C minor, Class 1 = C major, Class 168 = X -> N.C., Class 169 = N -> N.C.
    expect(formatChord(btcClassToChord(0))).toBe('Cm');
    expect(formatChord(btcClassToChord(1))).toBe('C');
    expect(formatChord(btcClassToChord(168))).toBe('N.C.');
    expect(formatChord(btcClassToChord(169))).toBe('N.C.');

    expect(foldQualityForVocabulary('dominant7', 'basic')).toBe('major');
    expect(foldQualityForVocabulary('dominant7', 'sevenths')).toBe('dominant7');
    expect(foldQualityForVocabulary('sus4', 'sevenths')).toBe('major');
    expect(foldQualityForVocabulary('sus4', 'extended')).toBe('sus4');
  });

  it('parses and formats extended qualities including 6/9 and 6/9/G slash chords', () => {
    expect(formatChord(parseChord('C6/9')!)).toBe('C6/9');
    expect(formatChord(parseChord('C6/9/G')!)).toBe('C6/9/G');
    expect(formatChord(parseChord('Dadd9')!)).toBe('Dadd9');
    expect(formatChord(parseChord('G7alt')!)).toBe('G7alt');
    expect(formatChord(parseChord('Fmaj7#11')!)).toBe('Fmaj7#11');
    expect(formatChord(parseChord('E5')!)).toBe('E5');
    expect(formatChord(parseChord('A7sus4')!)).toBe('A7sus4');
    expect(formatChord(parseChord('Dm9/C')!)).toBe('Dm9/C');
    expect(parseChord('C/9')).toBeNull();
  });

  it('extracts unique pitch classes including slash bass and classifies chord families', () => {
    expect([...chordPitchClasses(parseChord('C')!)].sort((a, b) => a - b)).toEqual([0, 4, 7]);
    // Chord-tone slash bass is deduplicated; non-chord slash bass is added
    expect([...chordPitchClasses(parseChord('C/E')!)].sort((a, b) => a - b)).toEqual([0, 4, 7]);
    expect([...chordPitchClasses(parseChord('G/A')!)].sort((a, b) => a - b)).toEqual([2, 7, 9, 11]);
    expect([...chordPitchClasses(parseChord('Am7')!)].sort((a, b) => a - b)).toEqual([0, 4, 7, 9]);
    expect(chordPitchClasses(parseChord('N.C.')!).size).toBe(0);

    expect(isMinorFamilyQuality('minor7')).toBe(true);
    expect(isMinorFamilyQuality('major')).toBe(false);
    expect(isDiminishedFamilyQuality('halfDiminished')).toBe(true);
    expect(isDiminishedFamilyQuality('minor')).toBe(false);
  });
});
