import { Chord, ChordQuality, ChordVocabulary, KeySignature, PitchClass } from './types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

// Flat keys: F, Bb, Eb, Ab, Db, Gb (major) and D, G, C, F, Bb, Eb (minor)
const FLAT_MAJOR_TONICS = new Set<PitchClass>([5, 10, 3, 8, 1, 6]);
const FLAT_MINOR_TONICS = new Set<PitchClass>([2, 7, 0, 5, 10, 3]);

export function prefersFlats(key: KeySignature | null): boolean {
  if (!key) return false;
  return key.mode === 'major' ? FLAT_MAJOR_TONICS.has(key.tonic) : FLAT_MINOR_TONICS.has(key.tonic);
}

export function formatPitchClass(pc: PitchClass, useFlats = false): string {
  return useFlats ? FLAT_NAMES[pc] : SHARP_NAMES[pc];
}

export const QUALITY_SUFFIX: Record<ChordQuality, string> = {
  major: '',
  minor: 'm',
  dominant7: '7',
  major7: 'maj7',
  minor7: 'm7',
  diminished: 'dim',
  diminished7: 'dim7',
  halfDiminished: 'm7b5',
  augmented: 'aug',
  sus2: 'sus2',
  sus4: 'sus4',
  dom7sus4: '7sus4',
  major6: '6',
  minor6: 'm6',
  add9: 'add9',
  minorAdd9: 'madd9',
  dom9: '9',
  major9: 'maj9',
  minor9: 'm9',
  minorMajor7: 'm(maj7)',
  sixNine: '6/9',
  dom11: '11',
  minor11: 'm11',
  dom13: '13',
  dom7b9: '7b9',
  dom7sharp9: '7#9',
  dom7sharp5: '7#5',
  dom7b5: '7b5',
  dom7alt: '7alt',
  dom9sus4: '9sus4',
  major7sharp11: 'maj7#11',
  power5: '5',
  noChord: 'N.C.',
};

export const COMMON_CHORD_QUALITIES: readonly ChordQuality[] = [
  'major',
  'minor',
  'dominant7',
  'major7',
  'minor7',
  'diminished',
  'diminished7',
  'halfDiminished',
  'augmented',
  'sus4',
  'sus2',
];

export const EXTENDED_CHORD_QUALITIES: readonly ChordQuality[] = [
  'dom7sus4',
  'major6',
  'minor6',
  'add9',
  'minorAdd9',
  'dom9',
  'major9',
  'minor9',
  'minorMajor7',
  'sixNine',
  'dom11',
  'minor11',
  'dom13',
  'dom7b9',
  'dom7sharp9',
  'dom7sharp5',
  'dom7b5',
  'dom7alt',
  'dom9sus4',
  'major7sharp11',
  'power5',
];

export function formatChord(chord: Chord, useFlats = false): string {
  if (chord.quality === 'noChord' || chord.root === null) return 'N.C.';
  const rootStr = formatPitchClass(chord.root, useFlats);
  const suffix = QUALITY_SUFFIX[chord.quality];
  const bassStr =
    chord.bass !== undefined && chord.bass !== null && chord.bass !== chord.root
      ? `/${formatPitchClass(chord.bass, useFlats)}`
      : '';
  return `${rootStr}${suffix}${bassStr}`;
}

export function formatKey(key: KeySignature | null): string {
  if (!key) return '—';
  const flats = prefersFlats(key);
  return `${formatPitchClass(key.tonic, flats)}${key.mode === 'minor' ? 'm' : ''}`;
}

export function chordsEqual(a: Chord, b: Chord): boolean {
  return a.root === b.root && a.quality === b.quality && (a.bass ?? null) === (b.bass ?? null);
}

export function transposeChord(chord: Chord, semitones: number): Chord {
  if (chord.quality === 'noChord' || chord.root === null) return chord;
  const shift = ((semitones % 12) + 12) % 12;
  const root = ((chord.root + shift) % 12) as PitchClass;
  const bass =
    chord.bass !== undefined && chord.bass !== null
      ? (((chord.bass + shift) % 12) as PitchClass)
      : chord.bass;
  return { ...chord, root, bass };
}

const NOTE_MAP: Record<string, PitchClass> = {
  C: 0, 'B#': 0,
  'C#': 1, DB: 1,
  D: 2,
  'D#': 3, EB: 3,
  E: 4, FB: 4,
  F: 5, 'E#': 5,
  'F#': 6, GB: 6,
  G: 7,
  'G#': 8, AB: 8,
  A: 9,
  'A#': 10, BB: 10,
  B: 11, CB: 11,
};

function parsePitchClass(token: string): PitchClass | null {
  const norm = token.trim().replace('♯', '#').replace('♭', 'b').toUpperCase();
  return norm in NOTE_MAP ? NOTE_MAP[norm] : null;
}

export function parseChord(input: string): Chord | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^(n\.?c\.?|none|no\s*chord)$/i.test(trimmed)) {
    return { root: null, quality: 'noChord' };
  }

  // Use lastIndexOf('/') and only treat the suffix as a slash bass if it is a valid pitch class,
  // so qualities containing '/' like "C6/9" and "C6/9/G" parse unambiguously.
  let mainPart = trimmed;
  let bass: PitchClass | null = null;
  const slashIdx = trimmed.lastIndexOf('/');
  if (slashIdx >= 0) {
    const candidateBass = trimmed.slice(slashIdx + 1).trim();
    const parsedBass = /^[A-Ga-g][#b♯♭]?$/.test(candidateBass) ? parsePitchClass(candidateBass) : null;
    if (parsedBass !== null) {
      mainPart = trimmed.slice(0, slashIdx).trim();
      bass = parsedBass;
    } else if (!/6\s*\/\s*9$/i.test(trimmed)) {
      return null;
    }
  }

  const rootMatch = mainPart.match(/^([A-Ga-g][#b♯♭]?)(.*)$/);
  if (!rootMatch) return null;

  const root = parsePitchClass(rootMatch[1]);
  if (root === null) return null;

  const qRaw = rootMatch[2].trim();
  const quality = parseQuality(qRaw);
  if (!quality) return null;

  return { root, quality, bass };
}

function parseQuality(q: string): ChordQuality | null {
  const norm = q.replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, '');
  const lower = norm.toLowerCase();
  if (lower === '' || lower === 'maj' || lower === 'major') return 'major';
  if (lower === 'm' || lower === 'min' || lower === 'minor' || lower === '-') return 'minor';
  if (lower === '5' || lower === 'power') return 'power5';
  if (lower === '7' || lower === 'dom7') return 'dominant7';
  if (lower === 'maj7' || lower === 'ma7' || lower === 'δ7' || lower === 'δ' || norm === 'M7' || norm === 'Δ7' || norm === 'Δ') return 'major7';
  if (lower === 'm7' || lower === 'min7' || lower === '-7') return 'minor7';
  if (lower === 'm7b5' || lower === 'min7b5' || lower === 'ø' || lower === 'ø7' || lower === 'halfdim') return 'halfDiminished';
  if (lower === 'dim' || lower === '°' || lower === 'o') return 'diminished';
  if (lower === 'dim7' || lower === '°7' || lower === 'o7') return 'diminished7';
  if (lower === 'aug' || lower === '+') return 'augmented';
  if (lower === '6' || lower === 'maj6') return 'major6';
  if (lower === 'm6' || lower === 'min6' || lower === '-6') return 'minor6';
  if (lower === 'm(maj7)' || lower === 'mmaj7' || lower === 'minmaj7' || lower === 'mΔ7') return 'minorMajor7';
  if (lower === 'sus2') return 'sus2';
  if (lower === 'sus4' || lower === 'sus') return 'sus4';
  if (lower === '7sus4' || lower === '7sus') return 'dom7sus4';
  if (lower === 'add9' || lower === '2') return 'add9';
  if (lower === 'madd9' || lower === 'minadd9' || lower === 'm(add9)') return 'minorAdd9';
  if (lower === '9' || lower === 'dom9') return 'dom9';
  if (lower === 'maj9' || lower === 'ma9' || norm === 'M9' || norm === 'Δ9') return 'major9';
  if (lower === 'm9' || lower === 'min9' || lower === '-9') return 'minor9';
  if (lower === '6/9' || lower === '69') return 'sixNine';
  if (lower === '11' || lower === 'dom11') return 'dom11';
  if (lower === 'm11' || lower === 'min11' || lower === '-11') return 'minor11';
  if (lower === '13' || lower === 'dom13') return 'dom13';
  if (lower === '7b9' || lower === '7(b9)') return 'dom7b9';
  if (lower === '7#9' || lower === '7(#9)') return 'dom7sharp9';
  if (lower === '7#5' || lower === '7(#5)' || lower === '7+' || lower === 'aug7') return 'dom7sharp5';
  if (lower === '7b5' || lower === '7(b5)') return 'dom7b5';
  if (lower === '7alt' || lower === 'alt') return 'dom7alt';
  if (lower === '9sus4' || lower === '9sus') return 'dom9sus4';
  if (lower === 'maj7#11' || lower === 'maj7(#11)' || norm === 'M7#11' || norm === 'Δ7#11') return 'major7sharp11';
  return null;
}

/** Exact 14 BTC large-vocabulary qualities per root. */
export const BTC_QUALITIES_PER_ROOT: readonly ChordQuality[] = [
  'minor', 'major', 'diminished', 'augmented',
  'minor6', 'major6', 'minor7', 'minorMajor7',
  'major7', 'dominant7', 'diminished7', 'halfDiminished',
  'sus2', 'sus4',
];

export function btcClassToChord(index: number): Chord {
  if (index < 0 || index >= 168) {
    return { root: null, quality: 'noChord' };
  }
  const root = Math.floor(index / 14) as PitchClass;
  const quality = BTC_QUALITIES_PER_ROOT[index % 14];
  return { root, quality };
}

export function foldQualityForVocabulary(quality: ChordQuality, vocab: ChordVocabulary): ChordQuality {
  if (vocab === 'extended' || quality === 'noChord') return quality;
  if (vocab === 'basic') {
    switch (quality) {
      case 'major':
      case 'dominant7':
      case 'major7':
      case 'major6':
      case 'sus2':
      case 'sus4':
      case 'dom7sus4':
      case 'augmented':
      case 'add9':
      case 'dom9':
      case 'major9':
      case 'sixNine':
      case 'dom11':
      case 'dom13':
      case 'dom7b9':
      case 'dom7sharp9':
      case 'dom7sharp5':
      case 'dom7b5':
      case 'dom7alt':
      case 'dom9sus4':
      case 'major7sharp11':
      case 'power5':
        return 'major';
      case 'minor':
      case 'minor7':
      case 'minor6':
      case 'minorMajor7':
      case 'minorAdd9':
      case 'minor9':
      case 'minor11':
        return 'minor';
      case 'diminished':
      case 'diminished7':
      case 'halfDiminished':
        return 'diminished';
      default:
        return quality;
    }
  }
  // sevenths
  switch (quality) {
    case 'major':
    case 'major6':
    case 'sus2':
    case 'sus4':
    case 'augmented':
    case 'add9':
    case 'sixNine':
    case 'power5':
      return 'major';
    case 'major9':
    case 'major7sharp11':
      return 'major7';
    case 'dom7sus4':
    case 'dom9':
    case 'dom11':
    case 'dom13':
    case 'dom7b9':
    case 'dom7sharp9':
    case 'dom7sharp5':
    case 'dom7b5':
    case 'dom7alt':
    case 'dom9sus4':
      return 'dominant7';
    case 'minor':
    case 'minor6':
    case 'minorMajor7':
    case 'minorAdd9':
      return 'minor';
    case 'minor9':
    case 'minor11':
      return 'minor7';
    case 'diminished':
    case 'diminished7':
      return 'diminished';
    default:
      return quality;
  }
}

export const NO_CHORD: Chord = { root: null, quality: 'noChord' };

/** Semitones above the root for every chord quality (matches Holst `ChordQuality.intervals`). */
export const CHORD_QUALITY_INTERVALS: Record<ChordQuality, readonly number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  dominant7: [0, 4, 7, 10],
  major7: [0, 4, 7, 11],
  minor7: [0, 3, 7, 10],
  diminished: [0, 3, 6],
  diminished7: [0, 3, 6, 9],
  halfDiminished: [0, 3, 6, 10],
  augmented: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dom7sus4: [0, 5, 7, 10],
  major6: [0, 4, 7, 9],
  minor6: [0, 3, 7, 9],
  add9: [0, 2, 4, 7],
  minorAdd9: [0, 2, 3, 7],
  dom9: [0, 2, 4, 7, 10],
  major9: [0, 2, 4, 7, 11],
  minor9: [0, 2, 3, 7, 10],
  minorMajor7: [0, 3, 7, 11],
  sixNine: [0, 2, 4, 7, 9],
  dom11: [0, 2, 5, 7, 10],
  minor11: [0, 2, 3, 5, 7, 10],
  dom13: [0, 2, 4, 7, 9, 10],
  dom7b9: [0, 1, 4, 7, 10],
  dom7sharp9: [0, 3, 4, 7, 10],
  dom7sharp5: [0, 4, 8, 10],
  dom7b5: [0, 4, 6, 10],
  dom7alt: [0, 1, 3, 4, 8, 10],
  dom9sus4: [0, 2, 5, 7, 10],
  major7sharp11: [0, 4, 6, 7, 11],
  power5: [0, 7],
  noChord: [],
};

const MINOR_FAMILY_QUALITIES = new Set<ChordQuality>([
  'minor',
  'minor7',
  'minor6',
  'minor9',
  'minorMajor7',
  'minor11',
  'minorAdd9',
]);

const DIMINISHED_FAMILY_QUALITIES = new Set<ChordQuality>([
  'diminished',
  'diminished7',
  'halfDiminished',
]);

export function isMinorFamilyQuality(quality: ChordQuality): boolean {
  return MINOR_FAMILY_QUALITIES.has(quality);
}

export function isDiminishedFamilyQuality(quality: ChordQuality): boolean {
  return DIMINISHED_FAMILY_QUALITIES.has(quality);
}

/** Unique pitch classes belonging to `chord`, including any slash bass note. */
export function chordPitchClasses(chord: Chord): Set<PitchClass> {
  const pcs = new Set<PitchClass>();
  if (chord.root === null || chord.quality === 'noChord') return pcs;
  for (const interval of CHORD_QUALITY_INTERVALS[chord.quality]) {
    pcs.add(((chord.root + interval) % 12) as PitchClass);
  }
  if (chord.bass !== undefined && chord.bass !== null) {
    pcs.add(chord.bass);
  }
  return pcs;
}
