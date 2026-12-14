import {
  DEFAULT_CHORDS_COLOR,
  DEFAULT_SECTIONS_COLOR,
  EditableTimelineSnapshot,
  SelectionRegion,
  StemRole,
  TrackState,
} from './types';

export const CHORDWAVE_FORMAT_VERSION = 1;

export interface ProjectAudioMeta {
  filename: string;
  mimeType: string;
  duration: number;
  sampleRate: number;
  embedded: boolean;
}

export interface ProjectStemEntry {
  trackId: string;
  role: StemRole;
  filename: string;
  mimeType: string;
}

export interface ProjectUIState {
  sectionsColor: string;
  chordsColor: string;
  region: SelectionRegion | null;
  loopEnabled: boolean;
  rate: number;
  semitones: number;
  cents: number;
  masterVolume: number;
}

export interface ChordWaveProjectV1 {
  formatVersion: 1;
  id: string;
  title: string;
  updatedAt: number;
  audio: ProjectAudioMeta | null;
  stems: ProjectStemEntry[];
  timeline: EditableTimelineSnapshot;
  tracks: TrackState[];
  ui: ProjectUIState;
}

export interface RecentProjectSummary {
  id: string;
  title: string;
  updatedAt: number;
  duration: number;
  stemCount: number;
  bpm: number | null;
  chordCount: number;
  hasAudio: boolean;
}

export function defaultProjectUI(): ProjectUIState {
  return {
    sectionsColor: DEFAULT_SECTIONS_COLOR,
    chordsColor: DEFAULT_CHORDS_COLOR,
    region: null,
    loopEnabled: false,
    rate: 1.0,
    semitones: 0,
    cents: 0,
    masterVolume: 1.0,
  };
}

export function parseChordWaveProjectJson(raw: string): ChordWaveProjectV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid project.json: could not parse JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid project.json: expected an object.');
  }
  const obj = parsed as Partial<ChordWaveProjectV1>;
  if (obj.formatVersion !== 1) {
    throw new Error(`Unsupported .chordwave format version: ${String(obj.formatVersion)}`);
  }
  if (!obj.timeline || typeof obj.timeline !== 'object') {
    throw new Error('Invalid project.json: missing timeline.');
  }

  const defaults = defaultProjectUI();
  return {
    formatVersion: 1,
    id: typeof obj.id === 'string' && obj.id ? obj.id : crypto.randomUUID(),
    title: typeof obj.title === 'string' ? obj.title : 'Untitled',
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
    audio: obj.audio ?? null,
    stems: Array.isArray(obj.stems) ? obj.stems : [],
    timeline: {
      grid: obj.timeline.grid ?? null,
      sections: Array.isArray(obj.timeline.sections) ? obj.timeline.sections : [],
      chords: Array.isArray(obj.timeline.chords) ? obj.timeline.chords : [],
      key: obj.timeline.key ?? null,
    },
    tracks: Array.isArray(obj.tracks) ? obj.tracks : [],
    ui: {
      sectionsColor: obj.ui?.sectionsColor || defaults.sectionsColor,
      chordsColor: obj.ui?.chordsColor || defaults.chordsColor,
      region: obj.ui?.region ?? null,
      loopEnabled: Boolean(obj.ui?.loopEnabled),
      rate: typeof obj.ui?.rate === 'number' ? obj.ui.rate : defaults.rate,
      semitones: typeof obj.ui?.semitones === 'number' ? obj.ui.semitones : defaults.semitones,
      cents: typeof obj.ui?.cents === 'number' ? obj.ui.cents : defaults.cents,
      masterVolume: typeof obj.ui?.masterVolume === 'number' ? obj.ui.masterVolume : defaults.masterVolume,
    },
  };
}

export function toRecentProjectSummary(project: ChordWaveProjectV1): RecentProjectSummary {
  const stemCount = project.tracks.filter((t) => t.role !== 'original').length;
  const duration =
    project.audio?.duration ??
    Math.max(0, ...project.tracks.map((t) => t.duration));
  return {
    id: project.id,
    title: project.title || 'Untitled',
    updatedAt: project.updatedAt,
    duration,
    stemCount,
    bpm: project.timeline.grid ? Math.round(project.timeline.grid.bpm) : null,
    chordCount: project.timeline.chords.length,
    hasAudio: Boolean(project.audio?.embedded || project.tracks.length > 0),
  };
}
