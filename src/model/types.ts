export type PitchClass = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export type ChordQuality =
  | 'major'
  | 'minor'
  | 'diminished'
  | 'augmented'
  | 'minor6'
  | 'major6'
  | 'minor7'
  | 'minorMajor7'
  | 'major7'
  | 'dominant7'
  | 'diminished7'
  | 'halfDiminished'
  | 'sus2'
  | 'sus4'
  | 'power5'
  | 'dom7sus4'
  | 'add9'
  | 'minorAdd9'
  | 'dom9'
  | 'major9'
  | 'minor9'
  | 'sixNine'
  | 'dom11'
  | 'minor11'
  | 'dom13'
  | 'dom7b9'
  | 'dom7sharp9'
  | 'dom7sharp5'
  | 'dom7b5'
  | 'dom7alt'
  | 'dom9sus4'
  | 'major7sharp11'
  | 'noChord';

export interface Chord {
  root: PitchClass | null; // null for noChord (N.C.)
  quality: ChordQuality;
  bass?: PitchClass | null;
}

export interface ChordCandidate {
  chord: Chord;
  match: number; // 0..1 calibrated match share
}

export interface ChordMarker {
  id: string;
  start: number; // seconds
  end: number | null; // null = extends to next marker or song end
  chord: Chord;
  match?: number; // detected confidence 0..1
  candidates?: ChordCandidate[];
  userEdited?: boolean;
}

export interface SectionMarker {
  id: string;
  start: number; // seconds
  end: number | null;
  name: string;
  color: string;
}

export interface BeatPoint {
  time: number; // seconds
  beatInBar: number; // 1-based (1 = downbeat)
  barIndex: number; // 1-based bar number (<= 0 for pickup bars)
  pinned?: boolean; // true if user manually positioned this bar line
}

export interface BarGrid {
  bpm: number;
  beatsPerBar: number; // e.g., 4 or 3
  beats: BeatPoint[];
}

export interface KeySignature {
  tonic: PitchClass;
  mode: 'major' | 'minor';
  userSet?: boolean;
}

export interface SelectionRegion {
  start: number;
  end: number;
}

export type StemRole = 'original' | 'vocals' | 'drums' | 'bass' | 'other' | 'guitar' | 'piano';

export type ChannelIsolation = 'stereo' | 'left' | 'right';

export interface EQFocusBand {
  frequency: number; // Hz (20..20000)
  gainDb: number;    // -12..+12 dB
  q: number;         // default ~1.4 (~1 octave)
}

export interface EQSettings {
  enabled: boolean;
  lowCutHz: number | null;  // highpass cutoff Hz, null = off
  highCutHz: number | null; // lowpass cutoff Hz, null = off
  focus: EQFocusBand | null; // peaking bell filter, null = off
}

export function isEQShaping(eq: EQSettings): boolean {
  if (!eq.enabled) return false;
  return (
    eq.lowCutHz !== null ||
    eq.highCutHz !== null ||
    (eq.focus !== null && Math.abs(eq.focus.gainDb) >= 0.5)
  );
}

export interface TrackState {
  id: string;
  name: string;
  role: StemRole;
  color: string;
  height: number; // px (76..400)
  muted: boolean;
  solo: boolean;
  volume: number; // 0..1.5 (1.0 = 0 dB)
  pan: number; // -1..+1
  isolation: ChannelIsolation;
  eq: EQSettings;
  duration: number;
  sampleRate: number;
}

export const DEFAULT_SECTIONS_COLOR = '#40C8E0'; // Teal
export const DEFAULT_CHORDS_COLOR = '#5E5CE6';   // Indigo
export const DEFAULT_ORIGINAL_HEIGHT = 266;
export const DEFAULT_TRACK_HEIGHT = 76;
export const MIN_TRACK_HEIGHT = 76;
export const MAX_TRACK_HEIGHT = 400;

export interface AudioTrackData {
  id: string;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  duration: number;
}

export type ChordVocabulary = 'basic' | 'sevenths' | 'extended';
export type BarSplits = 'never' | 'halfBar' | 'anyBeat';
export type ChangeRate = 'fewer' | 'normal' | 'more';

export interface BTCSettings {
  vocabulary: ChordVocabulary;
  barSplits: BarSplits;
  changeRate: ChangeRate;
}

export type DemucsVariant = 'htdemucs' | 'htdemucs_6s';

export interface EditableTimelineSnapshot {
  grid: BarGrid | null;
  sections: SectionMarker[];
  chords: ChordMarker[];
  key: KeySignature | null;
}

export function defaultEQSettings(): EQSettings {
  return {
    enabled: true,
    lowCutHz: null,
    highCutHz: null,
    focus: null,
  };
}
