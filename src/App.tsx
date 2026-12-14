import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Download, Heart, Layers, Lock, Music, Repeat, Trash2, Upload, X } from 'lucide-react';
import { ChordWaveAudioEngine } from './audio/audioEngine';
import {
  encodeM4A,
  encodeWav16,
  ExportFormat,
  isM4AExportSupported,
  renderOfflineMix,
  triggerBlobDownload,
} from './audio/audioExport';
import { extractWaveformPeaks, WaveformPeaks } from './audio/waveform';
import { AnalyzeFormResult, AnalyzeModal } from './components/AnalyzeModal';
import { BrandIcon } from './components/BrandIcon';
import { DONATE_URL, GITHUB_URL, GitHubIcon } from './components/ProjectLinks';
import { installTouchContextMenu } from './components/pointerInput';
import { BottomTransportBar } from './components/BottomTransportBar';
import { ChordPopover } from './components/ChordPopover';
import { EQPopover } from './components/EQPopover';
import { ExportModal } from './components/ExportModal';
import { KeyPopover } from './components/KeyPopover';
import { SaveProjectModal } from './components/SaveProjectModal';
import { SectionPopover } from './components/SectionPopover';
import { SettingsModal } from './components/SettingsModal';
import { SplitModal } from './components/SplitModal';
import { TempoPopover } from './components/TempoPopover';
import { TimelineView } from './components/TimelineView';
import { TopToolbar } from './components/TopToolbar';
import { IS_PHONE } from './device';
import { MLClient } from './ml/mlClient';
import { NO_CHORD, prefersFlats } from './model/chord';
import {
  buildUniformBarGrid,
  changeGridMeter,
  moveBarLine,
  scaleGridTempo,
  setBarOneAtTime,
} from './model/gridEdit';
import {
  CHORDWAVE_FORMAT_VERSION,
  ChordWaveProjectV1,
  ProjectAudioMeta,
  RecentProjectSummary,
} from './model/projectFormat';
import { AppSettings, loadAppSettings, saveAppSettings } from './model/settings';
import { buildChordSheetUrl, timelineToSheetDraft } from './model/sheetSeam';
import {
  activeLoopBounds,
  deleteMarkerLeavingGap,
  deleteMarkersLeavingGaps,
  effectiveMarkerEnd,
  escapeStep,
  insertMarker,
  makeSectionFromSpan,
  mergeDetectedWithUserEdits,
  mergeMarkers,
  moveMarker,
  resizeMarkerEdge,
  snapTimeToGrid,
  spliceChordsInRegion,
  stretchedMarkerEnd,
} from './model/timelineRules';
import {
  AudioTrackData,
  BarGrid,
  Chord,
  ChordMarker,
  DEFAULT_CHORDS_COLOR,
  DEFAULT_ORIGINAL_HEIGHT,
  DEFAULT_SECTIONS_COLOR,
  DEFAULT_TRACK_HEIGHT,
  defaultEQSettings,
  DemucsVariant,
  EditableTimelineSnapshot,
  KeySignature,
  SectionMarker,
  SelectionRegion,
  StemRole,
  TrackState,
} from './model/types';
import {
  canRedo,
  canUndo,
  createUndoStack,
  pushUndoState,
  redoState,
  undoState,
} from './model/undoHistory';
import { packChordWaveArchive, unpackChordWaveArchive } from './storage/chordwaveArchive';
import {
  FilePickerHandle,
  AUDIO_INPUT_ACCEPT,
  openFileWithPicker,
  PROJECT_INPUT_ACCEPT,
  saveChordWaveWithPicker,
  writeBytesToHandle,
} from './storage/fileAccess';
import {
  deleteProject,
  listRecentProjects,
  loadProjectBlob,
  loadProjectMetadata,
  requestPersistentStorage,
  saveProjectBlob,
  saveProjectMetadata,
} from './storage/localLibrary';

const WELCOME_FEATURES = [
  { icon: Layers, title: 'Split stems', text: 'Pull out vocals, drums, bass, guitar and more.' },
  { icon: Music, title: 'Find chords and tempo', text: 'See the chords, key and beats line up with the music.' },
  { icon: Repeat, title: 'Loop and slow down', text: 'Practice a tricky part at any speed or pitch.' },
  { icon: Download, title: 'Export', text: 'Make backing tracks and chord sheets.' },
];

const STEM_COLORS: Record<StemRole, string> = {
  original: '#60a5fa',
  vocals: '#ec4899',
  drums: '#f59e0b',
  bass: '#6366f1',
  other: '#14b8a6',
  guitar: '#22c55e',
  piano: '#a855f7',
};

const EMPTY_SNAPSHOT: EditableTimelineSnapshot = {
  grid: null,
  sections: [],
  chords: [],
  key: null,
};

const DEFAULT_PX_PER_SEC = 64;

function isTextEntryElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return ['text', 'search', 'number', 'email', 'url', 'password', 'tel'].includes(type);
  }
  return false;
}

function fmtShortDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export const App: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const locateAudioInputRef = useRef<HTMLInputElement | null>(null);
  const engineRef = useRef<ChordWaveAudioEngine | null>(null);
  const mlRef = useRef<MLClient | null>(null);
  const audioDataMapRef = useRef<Map<string, AudioTrackData>>(new Map());
  const originalBlobRef = useRef<Blob | null>(null);
  const originalMetaRef = useRef<ProjectAudioMeta | null>(null);
  const activeJobCancelRef = useRef<(() => void) | null>(null);
  const songGenRef = useRef(0);
  const viewportWidthRef = useRef(1200);
  const autoSaveTimerRef = useRef<number | null>(null);
  const savedSaveOptsRef = useRef<{ includeAudio: boolean; includeStems: boolean }>({
    includeAudio: true,
    includeStems: true,
  });

  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());
  const settingsRef = useRef(settings);
  // Long-press opens the right-click menus on touch screens
  useEffect(() => installTouchContextMenu(), []);

  useEffect(() => {
    settingsRef.current = settings;
    saveAppSettings(settings);
  }, [settings]);

  const [projectId, setProjectId] = useState<string | null>(null);
  const [songTitle, setSongTitle] = useState<string>('');
  const [tracks, setTracks] = useState<TrackState[]>([]);
  const [peaksMap, setPeaksMap] = useState<Map<string, WaveformPeaks>>(new Map());
  const [duration, setDuration] = useState(0);
  const [missingAudioFilename, setMissingAudioFilename] = useState<string | null>(null);

  const [fileHandle, setFileHandle] = useState<FilePickerHandle | null>(null);
  const fileHandleRef = useRef<FilePickerHandle | null>(null);
  fileHandleRef.current = fileHandle;
  const [hasUnsavedFileChanges, setHasUnsavedFileChanges] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProjectSummary[]>([]);

  const [history, setHistory] = useState(() => createUndoStack<EditableTimelineSnapshot>(EMPTY_SNAPSHOT));
  const timeline = history.present;

  const [playhead, setPlayhead] = useState(0);
  const [followPlayheadSeq, setFollowPlayheadSeq] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [region, setRegion] = useState<SelectionRegion | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);

  const [masterVolume, setMasterVolume] = useState(1.0);
  const [masterMuted, setMasterMuted] = useState(false);
  const [rate, setRate] = useState(1.0);
  const [semitones, setSemitones] = useState(0);
  const [cents, setCents] = useState(0);
  const [pxPerSec, setPxPerSec] = useState(DEFAULT_PX_PER_SEC);

  const [sectionsColor, setSectionsColor] = useState(DEFAULT_SECTIONS_COLOR);
  const [chordsColor, setChordsColor] = useState(DEFAULT_CHORDS_COLOR);
  const [selectedChordIds, setSelectedChordIds] = useState<Set<string>>(() => new Set());
  const [selectedSectionIds, setSelectedSectionIds] = useState<Set<string>>(() => new Set());
  const lastSelectedChordIdRef = useRef<string | null>(null);
  const lastSelectedSectionIdRef = useRef<string | null>(null);
  const [chordPopover, setChordPopover] = useState<{ marker: ChordMarker; rect: DOMRect; isNew?: boolean } | null>(null);
  const [sectionPopover, setSectionPopover] = useState<{ marker: SectionMarker; rect: DOMRect; isNew?: boolean } | null>(null);
  const [eqPopover, setEqPopover] = useState<{ trackId: string; rect: DOMRect } | null>(null);
  const [tempoPopoverRect, setTempoPopoverRect] = useState<DOMRect | null>(null);
  const [keyPopoverRect, setKeyPopoverRect] = useState<DOMRect | null>(null);

  const [showSplitModal, setShowSplitModal] = useState(false);
  const [showAnalyzeModal, setShowAnalyzeModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [saveDetail, setSaveDetail] = useState('');

  const [job, setJob] = useState<{ label: string; progress: number; detail: string; cpuHint?: boolean } | null>(null);
  const [webgpuFallback, setWebgpuFallback] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hasProject = projectId !== null;
  const hasAudio = audioDataMapRef.current.size > 0 && tracks.length > 0;

  const refreshRecentProjects = useCallback(async () => {
    const list = await listRecentProjects();
    setRecentProjects(list);
  }, []);

  // Initialize AudioEngine, MLClient, and Recent Projects list once
  useEffect(() => {
    const engine = new ChordWaveAudioEngine((t, playing) => {
      setPlayhead(t);
      setIsPlaying(playing);
    });
    engineRef.current = engine;
    mlRef.current = new MLClient({ releaseWorkersAfterJob: IS_PHONE });
    (window as unknown as Record<string, unknown>).__chordwaveEngine = engine;
    void refreshRecentProjects();
    return () => {
      delete (window as unknown as Record<string, unknown>).__chordwaveEngine;
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
      activeJobCancelRef.current?.();
      engine.dispose();
      mlRef.current?.dispose();
    };
  }, [refreshRecentProjects]);

  useEffect(() => {
    engineRef.current?.updateTrackStates(tracks);
  }, [tracks]);

  useEffect(() => {
    engineRef.current?.setMasterVolume(masterVolume);
  }, [masterVolume]);

  useEffect(() => {
    engineRef.current?.setMasterMuted(masterMuted);
  }, [masterMuted]);

  useEffect(() => {
    engineRef.current?.setRate(rate);
  }, [rate]);

  useEffect(() => {
    engineRef.current?.setSemitones(semitones + cents / 100);
  }, [semitones, cents]);

  useEffect(() => {
    engineRef.current?.setLoopRegion(activeLoopBounds(loopEnabled, region));
  }, [loopEnabled, region]);

  useEffect(() => {
    engineRef.current?.setMetronome(metronomeEnabled && Boolean(timeline.grid), timeline.grid);
  }, [metronomeEnabled, timeline.grid]);

  // Warn before closing tab if a job is running or a file-backed .chordwave has unsaved changes
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (job || (fileHandle && hasUnsavedFileChanges)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [job, fileHandle, hasUnsavedFileChanges]);

  const buildCurrentProjectSnapshot = useCallback(
    (overrideTitle?: string): ChordWaveProjectV1 => {
      const id = projectId || crypto.randomUUID();
      return {
        formatVersion: CHORDWAVE_FORMAT_VERSION,
        id,
        title: overrideTitle ?? (songTitle || 'Untitled'),
        updatedAt: Date.now(),
        audio: originalMetaRef.current,
        stems: tracks
          .filter((t) => t.role !== 'original')
          .map((t) => ({
            trackId: t.id,
            role: t.role,
            filename: `audio/stems/${t.role}.m4a`,
            mimeType: 'audio/mp4',
          })),
        timeline,
        tracks,
        ui: {
          sectionsColor,
          chordsColor,
          region,
          loopEnabled,
          rate,
          semitones,
          cents,
          masterVolume,
        },
      };
    },
    [
      projectId,
      songTitle,
      tracks,
      timeline,
      sectionsColor,
      chordsColor,
      region,
      loopEnabled,
      rate,
      semitones,
      cents,
      masterVolume,
    ]
  );

  // Debounced auto-save to IndexedDB (Layer 1) & dirty tracking for file-backed .chordwave
  const suppressDirtyOnceRef = useRef(false);
  useEffect(() => {
    if (!projectId) return;
    if (suppressDirtyOnceRef.current) {
      suppressDirtyOnceRef.current = false;
    } else if (fileHandleRef.current) {
      setHasUnsavedFileChanges(true);
    }

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    const gen = songGenRef.current;
    const snap = buildCurrentProjectSnapshot();
    autoSaveTimerRef.current = window.setTimeout(() => {
      if (songGenRef.current !== gen) return;
      void saveProjectMetadata(snap).then(() => {
        if (songGenRef.current === gen) void refreshRecentProjects();
      });
    }, 450);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [projectId, buildCurrentProjectSnapshot, refreshRecentProjects]);

  // Prune stale marker selection IDs after undo/redo, analyze, or popover delete
  useEffect(() => {
    const chordIds = new Set(timeline.chords.map((c) => c.id));
    setSelectedChordIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (chordIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (lastSelectedChordIdRef.current && !chordIds.has(lastSelectedChordIdRef.current)) {
      lastSelectedChordIdRef.current = null;
    }

    const sectionIds = new Set(timeline.sections.map((s) => s.id));
    setSelectedSectionIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (sectionIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (lastSelectedSectionIdRef.current && !sectionIds.has(lastSelectedSectionIdRef.current)) {
      lastSelectedSectionIdRef.current = null;
    }
  }, [timeline.chords, timeline.sections]);

  const commitTimeline = useCallback(
    (updater: (prev: EditableTimelineSnapshot) => EditableTimelineSnapshot) => {
      setHistory((h) => pushUndoState(h, updater(h.present)));
    },
    []
  );

  const runBeatThisAuto = useCallback(
    async (data: AudioTrackData, gen: number) => {
      if (!mlRef.current) return;
      setJob({ label: 'Detecting Tempo', progress: 0, detail: 'Analyzing beats and bars…' });
      const { promise, cancel } = mlRef.current.analyzeAudio({
        runTempo: true,
        runChords: false,
        left: data.left,
        right: data.right,
        sampleRate: data.sampleRate,
        existingGrid: null,
        btcSettings: settingsRef.current.btcDefaults,
        onProgress: (progress, detail) => {
          if (songGenRef.current === gen) {
            setJob({ label: 'Detecting Tempo', progress, detail });
          }
        },
      });
      activeJobCancelRef.current = cancel;

      try {
        const res = await promise;
        if (songGenRef.current !== gen) return;
        if (res.grid) {
          setHistory((h) => ({
            ...h,
            present: { ...h.present, grid: h.present.grid ?? res.grid },
          }));
        }
      } catch (err) {
        if (songGenRef.current !== gen) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'Cancelled') setErrorMessage(`Auto tempo detection failed: ${msg}`);
      } finally {
        if (songGenRef.current === gen) {
          activeJobCancelRef.current = null;
          setJob(null);
        }
      }
    },
    []
  );

  const loadProjectState = useCallback(
    async (
      proj: ChordWaveProjectV1,
      origBlob: Blob | null,
      stemBlobs: Map<string, Blob>,
      handle: FilePickerHandle | null,
      loadGen: number
    ) => {
      if (!engineRef.current) return;
      engineRef.current.clearAllTracks();
      audioDataMapRef.current.clear();

      originalBlobRef.current = origBlob;
      originalMetaRef.current = proj.audio;

      const nextPeaks = new Map<string, WaveformPeaks>();
      const loadedTracks: TrackState[] = [];
      let maxDuration = proj.audio?.duration ?? 0;

      if (origBlob) {
        const decoded = await engineRef.current.decodeFile(origBlob);
        if (songGenRef.current !== loadGen) return;
        const origState =
          proj.tracks.find((t) => t.role === 'original') ?? {
            id: 'original',
            name: proj.title,
            role: 'original' as StemRole,
            color: STEM_COLORS.original,
            height: DEFAULT_ORIGINAL_HEIGHT,
            muted: false,
            solo: false,
            volume: 1.0,
            pan: 0,
            isolation: 'stereo' as const,
            eq: defaultEQSettings(),
            duration: decoded.duration,
            sampleRate: decoded.sampleRate,
          };
        const data: AudioTrackData = {
          id: origState.id,
          left: decoded.left,
          right: decoded.right,
          sampleRate: decoded.sampleRate,
          duration: decoded.duration,
        };
        audioDataMapRef.current.set(origState.id, data);
        await engineRef.current.addTrack(origState, data);
        nextPeaks.set(origState.id, extractWaveformPeaks(decoded.left, decoded.right, decoded.sampleRate));
        loadedTracks.push(origState);
        maxDuration = Math.max(maxDuration, decoded.duration);
        setMissingAudioFilename(null);
      } else {
        setMissingAudioFilename(proj.audio?.filename || 'Original audio');
      }

      for (const tr of proj.tracks) {
        if (tr.role === 'original') continue;
        const blob = stemBlobs.get(tr.id);
        if (!blob) continue;
        const decoded = await engineRef.current.decodeFile(blob);
        if (songGenRef.current !== loadGen) return;
        const data: AudioTrackData = {
          id: tr.id,
          left: decoded.left,
          right: decoded.right,
          sampleRate: decoded.sampleRate,
          duration: decoded.duration,
        };
        audioDataMapRef.current.set(tr.id, data);
        await engineRef.current.addTrack(tr, data);
        nextPeaks.set(tr.id, extractWaveformPeaks(decoded.left, decoded.right, decoded.sampleRate));
        loadedTracks.push(tr);
        maxDuration = Math.max(maxDuration, decoded.duration);
      }

      // If only original audio loaded (e.g. .chordwave saved without stems), ensure it isn't left muted
      if (loadedTracks.length === 1 && loadedTracks[0].role === 'original' && loadedTracks[0].muted) {
        loadedTracks[0] = { ...loadedTracks[0], muted: false };
      }

      // If audio is missing, keep metadata tracks visible so timeline still renders
      const finalTracks = loadedTracks.length > 0 ? loadedTracks : proj.tracks;

      suppressDirtyOnceRef.current = true;
      setProjectId(proj.id);
      setSongTitle(proj.title);
      setTracks(finalTracks);
      setPeaksMap(nextPeaks);
      setDuration(Math.max(1, maxDuration));
      setHistory(createUndoStack(proj.timeline));
      setSectionsColor(proj.ui.sectionsColor);
      setChordsColor(proj.ui.chordsColor);
      setRegion(proj.ui.region);
      setLoopEnabled(proj.ui.loopEnabled);
      setRate(proj.ui.rate);
      setSemitones(proj.ui.semitones);
      setCents(proj.ui.cents);
      setMasterVolume(proj.ui.masterVolume);
      setSelectedChordIds(new Set());
      setSelectedSectionIds(new Set());
      lastSelectedChordIdRef.current = null;
      lastSelectedSectionIdRef.current = null;
      setPlayhead(0);
      setFollowPlayheadSeq((n) => n + 1);
      setPxPerSec(DEFAULT_PX_PER_SEC);
      setFileHandle(handle);
      setHasUnsavedFileChanges(false);
    },
    []
  );

  const handleOpenChordWaveFile = async (file: File, handle: FilePickerHandle | null = null) => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    activeJobCancelRef.current?.();
    activeJobCancelRef.current = null;
    setJob({ label: 'Opening Project', progress: 0.3, detail: `Unpacking ${file.name}…` });
    const loadGen = ++songGenRef.current;
    setErrorMessage(null);

    try {
      const unpacked = await unpackChordWaveArchive(file);
      if (songGenRef.current !== loadGen) return;

      // Fall back to cached audio/stems in local browser library when opening a lightweight .chordwave
      let resolvedOrigBlob = unpacked.originalBlob;
      if (!resolvedOrigBlob) {
        resolvedOrigBlob = await loadProjectBlob(unpacked.project.id, 'original');
        if (songGenRef.current !== loadGen) return;
      }

      const resolvedStemBlobs = new Map(unpacked.stemBlobs);
      for (const tr of unpacked.project.tracks) {
        if (tr.role === 'original' || resolvedStemBlobs.has(tr.id)) continue;
        const cached = await loadProjectBlob(unpacked.project.id, tr.id);
        if (songGenRef.current !== loadGen) return;
        if (cached) resolvedStemBlobs.set(tr.id, cached);
      }

      savedSaveOptsRef.current = {
        includeAudio: Boolean(unpacked.project.audio?.embedded),
        includeStems: unpacked.project.stems.length > 0,
      };

      await loadProjectState(
        unpacked.project,
        resolvedOrigBlob,
        resolvedStemBlobs,
        handle,
        loadGen
      );
      if (songGenRef.current !== loadGen) return;

      // Mirror into local library for auto-save (only write blobs newly unpacked from the archive)
      void requestPersistentStorage();
      await saveProjectMetadata(unpacked.project);
      if (unpacked.originalBlob) {
        await saveProjectBlob(unpacked.project.id, 'original', unpacked.originalBlob);
      }
      for (const [trackId, blob] of unpacked.stemBlobs) {
        await saveProjectBlob(unpacked.project.id, trackId, blob);
      }
      void refreshRecentProjects();
    } catch (err) {
      if (songGenRef.current !== loadGen) return;
      setErrorMessage(`Could not open .chordwave project: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (songGenRef.current === loadGen) {
        setJob(null);
      }
    }
  };

  const handleOpenRecentProject = async (id: string) => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    activeJobCancelRef.current?.();
    activeJobCancelRef.current = null;
    const loadGen = ++songGenRef.current;
    setErrorMessage(null);
    setJob({ label: 'Opening Project', progress: 0.25, detail: 'Loading from local library…' });

    try {
      const proj = await loadProjectMetadata(id);
      if (!proj) throw new Error('Project not found in local storage.');
      if (songGenRef.current !== loadGen) return;

      const origBlob = await loadProjectBlob(id, 'original');
      const stemBlobs = new Map<string, Blob>();
      for (const tr of proj.tracks) {
        if (tr.role === 'original') continue;
        const b = await loadProjectBlob(id, tr.id);
        if (b) stemBlobs.set(tr.id, b);
      }
      if (songGenRef.current !== loadGen) return;

      savedSaveOptsRef.current = { includeAudio: true, includeStems: true };
      await loadProjectState(proj, origBlob, stemBlobs, null, loadGen);
    } catch (err) {
      if (songGenRef.current !== loadGen) return;
      setErrorMessage(`Could not load project: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (songGenRef.current === loadGen) {
        setJob(null);
      }
    }
  };

  const handleImportFile = async (file: File) => {
    if (file.name.toLowerCase().endsWith('.chordwave')) {
      await handleOpenChordWaveFile(file, null);
      return;
    }
    if (!engineRef.current) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    activeJobCancelRef.current?.();
    activeJobCancelRef.current = null;
    setJob(null);
    const loadGen = ++songGenRef.current;

    setErrorMessage(null);
    try {
      const decoded = await engineRef.current.decodeFile(file);
      if (songGenRef.current !== loadGen) return;

      engineRef.current.clearAllTracks();
      audioDataMapRef.current.clear();
      savedSaveOptsRef.current = { includeAudio: true, includeStems: true };

      const newProjectId = crypto.randomUUID();
      const trackId = 'original';
      const title = file.name.replace(/\.[^.]+$/, '');
      const state: TrackState = {
        id: trackId,
        name: title,
        role: 'original',
        color: STEM_COLORS.original,
        height: DEFAULT_ORIGINAL_HEIGHT,
        muted: false,
        solo: false,
        volume: 1.0,
        pan: 0,
        isolation: 'stereo',
        eq: defaultEQSettings(),
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
      };
      const data: AudioTrackData = {
        id: trackId,
        left: decoded.left,
        right: decoded.right,
        sampleRate: decoded.sampleRate,
        duration: decoded.duration,
      };

      originalBlobRef.current = file;
      originalMetaRef.current = {
        filename: file.name,
        mimeType: file.type || 'audio/mp4',
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        embedded: true,
      };

      audioDataMapRef.current.set(trackId, data);
      await engineRef.current.addTrack(state, data);

      const peaks = extractWaveformPeaks(decoded.left, decoded.right, decoded.sampleRate);
      suppressDirtyOnceRef.current = true;
      setProjectId(newProjectId);
      setFileHandle(null);
      setHasUnsavedFileChanges(false);
      setMissingAudioFilename(null);
      setPeaksMap(new Map([[trackId, peaks]]));
      setTracks([state]);
      setSongTitle(title);
      setDuration(decoded.duration);
      setHistory(createUndoStack(EMPTY_SNAPSHOT));
      setRegion(null);
      setLoopEnabled(false);
      setSelectedChordIds(new Set());
      setSelectedSectionIds(new Set());
      lastSelectedChordIdRef.current = null;
      lastSelectedSectionIdRef.current = null;
      setPlayhead(0);
      setFollowPlayheadSeq((n) => n + 1);
      setPxPerSec(DEFAULT_PX_PER_SEC);

      // Persist original audio blob into local OPFS/IndexedDB library
      void requestPersistentStorage();
      void saveProjectBlob(newProjectId, 'original', file).catch(() => {});

      // Phones skip it: tempo detection needs more memory than a phone gives a tab
      if (settingsRef.current.autoAnalyzeBeats && !IS_PHONE) {
        void runBeatThisAuto(data, loadGen);
      }
    } catch (err) {
      setErrorMessage(`Could not decode audio: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleLocateMissingAudio = async (file: File) => {
    if (!engineRef.current || !projectId) return;
    const gen = songGenRef.current;
    setErrorMessage(null);
    try {
      const decoded = await engineRef.current.decodeFile(file);
      if (songGenRef.current !== gen) return;
      const origState =
        tracks.find((t) => t.role === 'original') ?? {
          id: 'original',
          name: songTitle || file.name.replace(/\.[^.]+$/, ''),
          role: 'original' as StemRole,
          color: STEM_COLORS.original,
          height: DEFAULT_ORIGINAL_HEIGHT,
          muted: false,
          solo: false,
          volume: 1.0,
          pan: 0,
          isolation: 'stereo' as const,
          eq: defaultEQSettings(),
          duration: decoded.duration,
          sampleRate: decoded.sampleRate,
        };
      const updatedOrig: TrackState = {
        ...origState,
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
      };
      const data: AudioTrackData = {
        id: updatedOrig.id,
        left: decoded.left,
        right: decoded.right,
        sampleRate: decoded.sampleRate,
        duration: decoded.duration,
      };
      originalBlobRef.current = file;
      originalMetaRef.current = {
        filename: file.name,
        mimeType: file.type || 'audio/mp4',
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        embedded: true,
      };
      audioDataMapRef.current.set(updatedOrig.id, data);
      await engineRef.current.addTrack(updatedOrig, data);
      const peaks = extractWaveformPeaks(decoded.left, decoded.right, decoded.sampleRate);
      setPeaksMap((prev) => new Map(prev).set(updatedOrig.id, peaks));
      setTracks((prev) =>
        prev.some((t) => t.id === updatedOrig.id)
          ? prev.map((t) => (t.id === updatedOrig.id ? updatedOrig : t))
          : [updatedOrig, ...prev]
      );
      setDuration(Math.max(duration, decoded.duration));
      setMissingAudioFilename(null);
      void saveProjectBlob(projectId, 'original', file).catch(() => {});
    } catch (err) {
      setErrorMessage(`Could not load audio: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveProjectToDisk = useCallback(
    async (opts?: { title: string; includeAudio: boolean; includeStems: boolean }) => {
      if (!projectId) return;
      const useOpts = opts ?? savedSaveOptsRef.current;
      const targetTitle = opts?.title ?? (songTitle || 'Untitled');
      if (opts) {
        savedSaveOptsRef.current = {
          includeAudio: opts.includeAudio,
          includeStems: opts.includeStems,
        };
        if (opts.title && opts.title !== songTitle) {
          suppressDirtyOnceRef.current = true;
          setSongTitle(opts.title);
        }
      }

      setSavingProject(true);
      setSaveDetail('Preparing project…');
      setErrorMessage(null);
      try {
        const snap = buildCurrentProjectSnapshot(targetTitle);
        const bytes = await packChordWaveArchive({
          project: snap,
          originalBlob: originalBlobRef.current,
          tracks,
          audioMap: audioDataMapRef.current,
          includeAudio: useOpts.includeAudio,
          includeStems: useOpts.includeStems,
          onProgress: setSaveDetail,
        });

        if (!opts && fileHandle) {
          try {
            await writeBytesToHandle(fileHandle, bytes);
            setHasUnsavedFileChanges(false);
          } catch (writeErr) {
            if (writeErr instanceof DOMException && writeErr.name === 'NotAllowedError') {
              const res = await saveChordWaveWithPicker(targetTitle, bytes);
              if (!res.cancelled) {
                if (res.handle) {
                  setFileHandle(res.handle);
                }
                setHasUnsavedFileChanges(false);
              }
            } else {
              throw writeErr;
            }
          }
        } else {
          const res = await saveChordWaveWithPicker(targetTitle, bytes);
          if (!res.cancelled) {
            if (res.handle) {
              setFileHandle(res.handle);
            }
            setHasUnsavedFileChanges(false);
            setShowSaveModal(false);
          }
        }
      } catch (err) {
        setErrorMessage(`Could not save project: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setSavingProject(false);
        setSaveDetail('');
      }
    },
    [projectId, songTitle, buildCurrentProjectSnapshot, tracks, fileHandle]
  );

  const handleSaveShortcutOrClick = useCallback(() => {
    if (!projectId || job || savingProject) return;
    if (fileHandle) {
      void handleSaveProjectToDisk();
    } else {
      setShowSaveModal(true);
    }
  }, [projectId, job, savingProject, fileHandle, handleSaveProjectToDisk]);

  const handleSaveAsProject = useCallback(() => {
    if (!projectId || job || savingProject) return;
    setShowSaveModal(true);
  }, [projectId, job, savingProject]);

  const handleOpenClick = useCallback(async (kind: 'audio' | 'project') => {
    const res = await openFileWithPicker(kind);
    if (res === null) {
      (kind === 'audio' ? fileInputRef : projectInputRef).current?.click();
      return;
    }
    if (res.cancelled) return;
    if (res.file.name.toLowerCase().endsWith('.chordwave')) {
      await handleOpenChordWaveFile(res.file, res.handle);
    } else {
      // Never attach an audio file handle as the .chordwave save target
      await handleImportFile(res.file);
    }
  }, []);

  const handleCloseProject = useCallback(async () => {
    if (!projectId) return;
    if (fileHandle && hasUnsavedFileChanges) {
      const ok = window.confirm(
        'You have unsaved changes to your .chordwave file on disk (a copy is still auto-saved in your browser). Close this project anyway?'
      );
      if (!ok) return;
    }

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
      const snap = buildCurrentProjectSnapshot();
      await saveProjectMetadata(snap).catch(() => {});
    }

    songGenRef.current += 1;
    activeJobCancelRef.current?.();
    activeJobCancelRef.current = null;
    setJob(null);

    engineRef.current?.clearAllTracks();
    audioDataMapRef.current.clear();
    originalBlobRef.current = null;
    originalMetaRef.current = null;
    savedSaveOptsRef.current = { includeAudio: true, includeStems: true };

    setProjectId(null);
    setSongTitle('');
    setTracks([]);
    setPeaksMap(new Map());
    setDuration(0);
    setMissingAudioFilename(null);
    setFileHandle(null);
    setHasUnsavedFileChanges(false);
    setHistory(createUndoStack<EditableTimelineSnapshot>(EMPTY_SNAPSHOT));
    setPlayhead(0);
    setPxPerSec(DEFAULT_PX_PER_SEC);
    setIsPlaying(false);
    setRegion(null);
    setLoopEnabled(false);
    setMetronomeEnabled(false);
    setRate(1.0);
    setSemitones(0);
    setCents(0);
    setSelectedChordIds(new Set());
    setSelectedSectionIds(new Set());
    lastSelectedChordIdRef.current = null;
    lastSelectedSectionIdRef.current = null;
    setChordPopover(null);
    setSectionPopover(null);
    setEqPopover(null);
    setTempoPopoverRect(null);
    setKeyPopoverRect(null);
    setShowSplitModal(false);
    setShowAnalyzeModal(false);
    setShowExportModal(false);
    setShowSaveModal(false);
    setErrorMessage(null);
    void refreshRecentProjects();
  }, [projectId, fileHandle, hasUnsavedFileChanges, buildCurrentProjectSnapshot, refreshRecentProjects]);

  const handleOpenChordSheet = useCallback(() => {
    if (!projectId || timeline.chords.length === 0) return;
    try {
      const text = timelineToSheetDraft({
        title: songTitle,
        key: timeline.key,
        grid: timeline.grid,
        sections: timeline.sections,
        chords: timeline.chords,
        options: settings.sheetExport,
      });
      const url = buildChordSheetUrl(text);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setErrorMessage(
        `Could not open ChordSheet: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, [projectId, songTitle, timeline, settings.sheetExport]);

  const handleStartSplit = async (variant: DemucsVariant) => {
    const origData = audioDataMapRef.current.get('original');
    if (!origData || !mlRef.current || !engineRef.current) return;
    const gen = songGenRef.current;
    const curProjectId = projectId;

    const stemCountLabel = variant === 'htdemucs_6s' ? '6 Stems' : '4 Stems';
    setErrorMessage(null);
    setJob({ label: `Splitting (${stemCountLabel})`, progress: 0, detail: 'Starting…' });

    const { promise, cancel } = mlRef.current.separateStems({
      variant,
      left: origData.left,
      right: origData.right,
      sampleRate: origData.sampleRate,
      onProgress: (progress, detail, provider) => {
        if (provider === 'wasm') setWebgpuFallback(true);
        else if (provider === 'webgpu') setWebgpuFallback(false);
        if (songGenRef.current === gen) {
          setJob((prev) => ({
            label: `Splitting (${stemCountLabel})`,
            progress,
            detail,
            cpuHint: provider === 'wasm' || (provider !== 'webgpu' && prev?.cpuHint),
          }));
        }
      },
    });
    activeJobCancelRef.current = cancel;

    try {
      const res = await promise;
      setWebgpuFallback(res.provider === 'wasm');
      if (songGenRef.current !== gen) return;

      for (const id of [...audioDataMapRef.current.keys()]) {
        if (id !== 'original') {
          engineRef.current.removeTrack(id);
          audioDataMapRef.current.delete(id);
        }
      }

      const newStemTracks: TrackState[] = [];
      const newStemPeaks: [string, WaveformPeaks][] = [];

      for (const stem of res.stems) {
        const id = `stem-${stem.role}`;
        const dur = stem.left.length / res.sampleRate;
        const st: TrackState = {
          id,
          name: stem.name,
          role: stem.role,
          color: STEM_COLORS[stem.role] ?? '#14b8a6',
          height: DEFAULT_TRACK_HEIGHT,
          muted: false,
          solo: false,
          volume: 1.0,
          pan: 0,
          isolation: 'stereo',
          eq: defaultEQSettings(),
          duration: dur,
          sampleRate: res.sampleRate,
        };
        const data: AudioTrackData = {
          id,
          left: stem.left,
          right: stem.right,
          sampleRate: res.sampleRate,
          duration: dur,
        };
        audioDataMapRef.current.set(id, data);
        await engineRef.current.addTrack(st, data);
        newStemPeaks.push([id, extractWaveformPeaks(stem.left, stem.right, res.sampleRate)]);
        newStemTracks.push(st);
      }

      if (songGenRef.current !== gen) return;

      setTracks((prev) => {
        const orig = prev.find((t) => t.role === 'original');
        return orig ? [{ ...orig, muted: true, height: 96 }, ...newStemTracks] : newStemTracks;
      });
      setPeaksMap((prev) => {
        const next = new Map<string, WaveformPeaks>();
        if (prev.has('original')) next.set('original', prev.get('original')!);
        for (const [id, p] of newStemPeaks) next.set(id, p);
        return next;
      });

      // Persist encoded stems into local library in the background (guarded by songGenRef)
      if (curProjectId && isM4AExportSupported()) {
        void (async () => {
          for (const stem of res.stems) {
            if (songGenRef.current !== gen) return;
            try {
              const m4a = await encodeM4A(stem.left, stem.right, res.sampleRate, 256_000);
              if (songGenRef.current !== gen) return;
              await saveProjectBlob(
                curProjectId,
                `stem-${stem.role}`,
                new Blob([m4a.slice()], { type: 'audio/mp4' })
              );
            } catch {
              // non-fatal background cache failure
            }
          }
        })();
      }
    } catch (err) {
      if (songGenRef.current !== gen) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== 'Cancelled') setErrorMessage(`Stem split failed: ${msg}`);
    } finally {
      if (songGenRef.current === gen) {
        activeJobCancelRef.current = null;
        setJob(null);
      }
    }
  };

  const handleStartAnalyze = async (form: AnalyzeFormResult) => {
    if (!mlRef.current) return;
    const gen = songGenRef.current;
    setErrorMessage(null);

    const sourceDatas = form.sourceTrackIds
      .map((id) => audioDataMapRef.current.get(id))
      .filter((d): d is AudioTrackData => Boolean(d));
    const orig = audioDataMapRef.current.get('original');
    const chosen = sourceDatas.length > 0 ? sourceDatas : orig ? [orig] : [];
    if (chosen.length === 0) return;

    const sampleRate = chosen[0].sampleRate;
    const fullLen = chosen[0].left.length;

    // For region-scoped chord-only analysis, slice audio with ±5s context padding
    const useRegionSlice = form.scope === 'region' && !form.runTempo && region !== null;
    const padSec = 5.0;
    const sliceStartSec = useRegionSlice ? Math.max(0, region.start - padSec) : 0;
    const sliceEndSec = useRegionSlice ? Math.min(duration, region.end + padSec) : duration;
    const startSample = Math.max(0, Math.floor(sliceStartSec * sampleRate));
    const endSample = Math.min(fullLen, Math.ceil(sliceEndSec * sampleRate));
    const sliceLen = Math.max(1, endSample - startSample);
    const sliceDur = sliceLen / sampleRate;

    const sumL = new Float32Array(sliceLen);
    const sumR = new Float32Array(sliceLen);
    for (const d of chosen) {
      const limit = Math.min(endSample, d.left.length);
      for (let i = startSample; i < limit; i++) {
        sumL[i - startSample] += d.left[i];
        sumR[i - startSample] += d.right[i];
      }
    }

    // Shift & filter existingGrid beats into slice-relative coordinates when slicing
    let workerGrid: BarGrid | null = timeline.grid;
    if (useRegionSlice && timeline.grid) {
      const shiftedBeats = timeline.grid.beats
        .map((b) => ({ ...b, time: b.time - sliceStartSec }))
        .filter((b) => b.time >= 0 && b.time < sliceDur);
      workerGrid = { ...timeline.grid, beats: shiftedBeats };
    }

    setJob({ label: 'Analyzing', progress: 0, detail: 'Starting…' });
    const { promise, cancel } = mlRef.current.analyzeAudio({
      runTempo: form.runTempo,
      runChords: form.runChords,
      left: sumL,
      right: sumR,
      sampleRate,
      existingGrid: workerGrid,
      btcSettings: settingsRef.current.btcDefaults,
      onProgress: (progress, detail) => {
        if (songGenRef.current === gen) setJob({ label: 'Analyzing', progress, detail });
      },
    });
    activeJobCancelRef.current = cancel;

    try {
      const res = await promise;
      if (songGenRef.current !== gen) return;

      const offsetChords =
        res.chords && useRegionSlice
          ? res.chords.map((c) => ({
              ...c,
              start: c.start + sliceStartSec,
              end: c.end !== null ? c.end + sliceStartSec : null,
            }))
          : res.chords;

      commitTimeline((prev) => {
        const nextGrid = form.runTempo && res.grid ? res.grid : prev.grid;
        let nextChords = prev.chords;
        if (form.runChords && offsetChords) {
          if (form.scope === 'region' && region) {
            const spliced = spliceChordsInRegion(prev.chords, offsetChords, region, duration);
            nextChords = form.keepUserEdits
              ? mergeDetectedWithUserEdits(prev.chords, spliced, duration)
              : spliced;
          } else {
            nextChords = form.keepUserEdits
              ? mergeDetectedWithUserEdits(prev.chords, offsetChords, duration)
              : offsetChords;
          }
        }
        const nextKey =
          form.scope === 'whole' && form.runChords && res.key && !prev.key?.userSet
            ? res.key
            : prev.key;
        return { ...prev, grid: nextGrid, chords: nextChords, key: nextKey };
      });
    } catch (err) {
      if (songGenRef.current !== gen) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== 'Cancelled') setErrorMessage(`Analysis failed: ${msg}`);
    } finally {
      if (songGenRef.current === gen) {
        activeJobCancelRef.current = null;
        setJob(null);
      }
    }
  };

  const handleExportAudio = async (opts: {
    scope: 'full' | 'region';
    format: ExportFormat;
    bitrate: number;
    filename: string;
  }) => {
    setExporting(true);
    setErrorMessage(null);
    try {
      const rendered = await renderOfflineMix({
        tracks,
        audioMap: audioDataMapRef.current,
        region: opts.scope === 'region' ? region : null,
      });
      if (opts.format === 'wav') {
        const wav = encodeWav16(rendered.left, rendered.right, rendered.sampleRate);
        triggerBlobDownload(wav, `${opts.filename}.wav`, 'audio/wav');
      } else {
        const m4a = await encodeM4A(rendered.left, rendered.right, rendered.sampleRate, opts.bitrate);
        triggerBlobDownload(m4a, `${opts.filename}.m4a`, 'audio/mp4');
      }
      setShowExportModal(false);
    } catch (err) {
      setErrorMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleTogglePlay = useCallback(() => {
    if (!engineRef.current || !hasAudio) return;
    if (isPlaying) engineRef.current.pause();
    else engineRef.current.play();
  }, [isPlaying, hasAudio]);

  const handleHome = useCallback(() => {
    engineRef.current?.seek(0);
    setFollowPlayheadSeq((n) => n + 1);
  }, []);

  const handleScrubSeek = useCallback((t: number) => {
    engineRef.current?.seek(t);
    setFollowPlayheadSeq((n) => n + 1);
  }, []);

  const handleToggleLoop = useCallback(() => {
    if (!region) return;
    setLoopEnabled((v) => !v);
  }, [region]);

  const handleRegionChange = useCallback((next: SelectionRegion | null, autoLoop = false) => {
    setRegion(next);
    if (!next) {
      setLoopEnabled(false);
    } else if (autoLoop) {
      setLoopEnabled(true);
    }
  }, []);

  // Capture-phase global keyboard handler: Space ALWAYS toggles Play/Pause unless typing in text!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) handleSaveAsProject();
        else handleSaveShortcutOrClick();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void handleOpenClick(e.shiftKey ? 'project' : 'audio');
        return;
      }

      if (isTextEntryElement(e.target)) return;

      if (e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          handleTogglePlay();
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      const onInteractive = Boolean(target?.closest('button, [role="button"], a, select'));

      if (e.key === 'Home') {
        e.preventDefault();
        handleHome();
      } else if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey && !onInteractive) {
        e.preventDefault();
        handleToggleLoop();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) setHistory((h) => redoState(h));
        else setHistory((h) => undoState(h));
      } else if (e.key === 'Escape') {
        const hadOverlay =
          showSplitModal ||
          showAnalyzeModal ||
          showExportModal ||
          showSaveModal ||
          showSettingsModal ||
          Boolean(chordPopover || sectionPopover || eqPopover || tempoPopoverRect || keyPopoverRect) ||
          Boolean(document.querySelector('.popover-card, .modal-card, .context-menu'));

        if (hadOverlay) {
          setShowSplitModal(false);
          setShowAnalyzeModal(false);
          setShowExportModal(false);
          setShowSaveModal(false);
          setShowSettingsModal(false);
          setChordPopover(null);
          setSectionPopover(null);
          setEqPopover(null);
          setTempoPopoverRect(null);
          setKeyPopoverRect(null);
          return;
        }

        const step = escapeStep({ selectedChordIds, selectedSectionIds, region });
        setSelectedChordIds(step.selectedChordIds);
        setSelectedSectionIds(step.selectedSectionIds);
        if (step.selectedChordIds.size === 0) lastSelectedChordIdRef.current = null;
        if (step.selectedSectionIds.size === 0) lastSelectedSectionIdRef.current = null;
        setRegion(step.region);
        if (step.disableLoop) setLoopEnabled(false);
      } else if ((e.key === 'Backspace' || e.key === 'Delete') && !onInteractive) {
        if (selectedChordIds.size > 0) {
          e.preventDefault();
          commitTimeline((prev) => ({
            ...prev,
            chords: deleteMarkersLeavingGaps(prev.chords, selectedChordIds),
          }));
          setSelectedChordIds(new Set());
          setChordPopover(null);
        } else if (selectedSectionIds.size > 0) {
          e.preventDefault();
          commitTimeline((prev) => ({
            ...prev,
            sections: deleteMarkersLeavingGaps(prev.sections, selectedSectionIds),
          }));
          setSelectedSectionIds(new Set());
          setSectionPopover(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    chordPopover,
    commitTimeline,
    eqPopover,
    handleHome,
    handleOpenClick,
    handleSaveAsProject,
    handleSaveShortcutOrClick,
    handleToggleLoop,
    handleTogglePlay,
    keyPopoverRect,
    region,
    sectionPopover,
    selectedChordIds,
    selectedSectionIds,
    showAnalyzeModal,
    showExportModal,
    showSaveModal,
    showSettingsModal,
    showSplitModal,
    tempoPopoverRect,
  ]);

  const popoverAnchorForLane = (laneSelector: string, startSec: number): DOMRect => {
    const laneEl = document.querySelector(laneSelector);
    const lanesCol = document.querySelector('.lanes-col');
    if (laneEl && lanesCol) {
      const laneRect = laneEl.getBoundingClientRect();
      const colRect = lanesCol.getBoundingClientRect();
      const rawLeft = colRect.left + startSec * pxPerSec - lanesCol.scrollLeft;
      const clampedLeft = Math.max(colRect.left + 8, Math.min(colRect.right - 295, rawLeft));
      return new DOMRect(clampedLeft, laneRect.top, 40, laneRect.height);
    }
    return new DOMRect(300, 90, 40, 32);
  };

  const handleAddSection = (opts?: { atTime?: number; fromRegion?: boolean }) => {
    const useRegion = Boolean(region && (opts?.fromRegion || (opts?.atTime === undefined && loopEnabled)));
    const baseT = opts?.atTime !== undefined ? opts.atTime : playhead;
    const start = useRegion ? region!.start : snapTimeToGrid(baseT, timeline.grid);
    const end = useRegion
      ? region!.end
      : stretchedMarkerEnd(timeline.sections, start, duration);
    const draft = makeSectionFromSpan(start, end, '', '');
    setChordPopover(null);
    setSectionPopover({
      marker: draft,
      rect: popoverAnchorForLane('.sections-row', start),
      isNew: true,
    });
  };

  const handleAddChord = (opts?: { atTime?: number; fromRegion?: boolean }) => {
    const useRegion = Boolean(region && (opts?.fromRegion || (opts?.atTime === undefined && loopEnabled)));
    const baseT = opts?.atTime !== undefined ? opts.atTime : playhead;
    const start = useRegion ? region!.start : snapTimeToGrid(baseT, timeline.grid);
    const barDur = timeline.grid ? (60 / timeline.grid.bpm) * timeline.grid.beatsPerBar : 2.0;
    const end = useRegion ? region!.end : Math.min(duration, start + barDur);
    const draft: ChordMarker = {
      id: crypto.randomUUID(),
      start,
      end,
      chord: NO_CHORD,
      userEdited: true,
    };
    setSectionPopover(null);
    setChordPopover({
      marker: draft,
      rect: popoverAnchorForLane('.chords-row', start),
      isNew: true,
    });
  };

  const handleCreateSectionFromChords = (explicitIds?: ReadonlySet<string>) => {
    const ids = explicitIds ?? selectedChordIds;
    if (ids.size === 0) return;
    let minStart = Infinity;
    let maxEnd = 0;
    timeline.chords.forEach((cm, idx) => {
      if (ids.has(cm.id)) {
        if (cm.start < minStart) minStart = cm.start;
        const end = effectiveMarkerEnd(timeline.chords, idx, duration);
        if (end > maxEnd) maxEnd = end;
      }
    });
    if (!Number.isFinite(minStart) || maxEnd <= minStart) return;
    const draft = makeSectionFromSpan(minStart, maxEnd, '', '');
    setChordPopover(null);
    setSectionPopover({
      marker: draft,
      rect: popoverAnchorForLane('.sections-row', minStart),
      isNew: true,
    });
  };

  const handleMergeChords = (explicitIds?: ReadonlySet<string>) => {
    const ids = explicitIds ?? selectedChordIds;
    if (ids.size < 2) return;
    commitTimeline((prev) => ({
      ...prev,
      chords: mergeMarkers(prev.chords, ids, duration).map((c) =>
        ids.has(c.id) ? { ...c, userEdited: true } : c
      ),
    }));
    setSelectedChordIds(new Set());
  };

  const handleMergeSections = (explicitIds?: ReadonlySet<string>) => {
    const ids = explicitIds ?? selectedSectionIds;
    if (ids.size < 2) return;
    commitTimeline((prev) => ({
      ...prev,
      sections: mergeMarkers(prev.sections, ids, duration),
    }));
    setSelectedSectionIds(new Set());
  };

  const handleDeleteChords = (explicitIds?: ReadonlySet<string>) => {
    const ids = explicitIds ?? selectedChordIds;
    if (ids.size === 0) return;
    commitTimeline((prev) => ({
      ...prev,
      chords: deleteMarkersLeavingGaps(prev.chords, ids),
    }));
    setSelectedChordIds(new Set());
    setChordPopover(null);
  };

  const handleDeleteSections = (explicitIds?: ReadonlySet<string>) => {
    const ids = explicitIds ?? selectedSectionIds;
    if (ids.size === 0) return;
    commitTimeline((prev) => ({
      ...prev,
      sections: deleteMarkersLeavingGaps(prev.sections, ids),
    }));
    setSelectedSectionIds(new Set());
    setSectionPopover(null);
  };

  const handleSelectChord = (id: string, opts: { shift: boolean; meta: boolean }) => {
    setSelectedSectionIds(new Set());
    lastSelectedSectionIdRef.current = null;
    setSectionPopover(null);
    setChordPopover(null);
    if (opts.shift && lastSelectedChordIdRef.current) {
      const i1 = timeline.chords.findIndex((c) => c.id === lastSelectedChordIdRef.current);
      const i2 = timeline.chords.findIndex((c) => c.id === id);
      if (i1 >= 0 && i2 >= 0) {
        const [lo, hi] = i1 <= i2 ? [i1, i2] : [i2, i1];
        setSelectedChordIds(new Set(timeline.chords.slice(lo, hi + 1).map((c) => c.id)));
        return;
      }
    }
    if (opts.meta) {
      setSelectedChordIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      lastSelectedChordIdRef.current = id;
      return;
    }
    setSelectedChordIds(new Set([id]));
    lastSelectedChordIdRef.current = id;
  };

  const handleSelectSection = (id: string, opts: { shift: boolean; meta: boolean }) => {
    setSelectedChordIds(new Set());
    lastSelectedChordIdRef.current = null;
    setChordPopover(null);
    setSectionPopover(null);
    if (opts.shift && lastSelectedSectionIdRef.current) {
      const i1 = timeline.sections.findIndex((s) => s.id === lastSelectedSectionIdRef.current);
      const i2 = timeline.sections.findIndex((s) => s.id === id);
      if (i1 >= 0 && i2 >= 0) {
        const [lo, hi] = i1 <= i2 ? [i1, i2] : [i2, i1];
        setSelectedSectionIds(new Set(timeline.sections.slice(lo, hi + 1).map((s) => s.id)));
        return;
      }
    }
    if (opts.meta) {
      setSelectedSectionIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      lastSelectedSectionIdRef.current = id;
      return;
    }
    setSelectedSectionIds(new Set([id]));
    lastSelectedSectionIdRef.current = id;
  };

  const handleSaveChord = (id: string, chord: Chord) => {
    if (chordPopover?.isNew && chordPopover.marker.id === id) {
      const created: ChordMarker = { ...chordPopover.marker, chord, userEdited: true };
      commitTimeline((prev) => ({
        ...prev,
        chords: insertMarker(prev.chords, created, duration),
      }));
      setSelectedChordIds(new Set([created.id]));
      setSelectedSectionIds(new Set());
      lastSelectedChordIdRef.current = created.id;
      return;
    }
    commitTimeline((prev) => ({
      ...prev,
      chords: prev.chords.map((c) =>
        c.id === id ? { ...c, chord, match: undefined, userEdited: true } : c
      ),
    }));
  };

  const handleSaveSection = (id: string, name: string, color: string) => {
    if (sectionPopover?.isNew && sectionPopover.marker.id === id) {
      const created: SectionMarker = { ...sectionPopover.marker, name, color };
      commitTimeline((prev) => ({
        ...prev,
        sections: insertMarker(prev.sections, created, duration),
      }));
      setSelectedSectionIds(new Set([created.id]));
      setSelectedChordIds(new Set());
      lastSelectedSectionIdRef.current = created.id;
      engineRef.current?.seek(created.start);
      return;
    }
    commitTimeline((prev) => ({
      ...prev,
      sections: prev.sections.map((s) => (s.id === id ? { ...s, name, color } : s)),
    }));
  };

  const handleApplyTempo = (bpm: number, beatsPerBar: number) => {
    const anchor = timeline.grid?.beats.find((b) => b.barIndex === 1 && b.beatInBar === 1)?.time ?? 0;
    const nextGrid = buildUniformBarGrid(bpm, beatsPerBar, duration, anchor);
    commitTimeline((prev) => ({ ...prev, grid: nextGrid }));
  };

  const handleChangeKey = (nextKey: KeySignature | null) => {
    commitTimeline((prev) => ({ ...prev, key: nextKey }));
  };

  const handleZoomFit = () => {
    if (duration <= 0) return;
    const fit = Math.max(8, Math.min(200, viewportWidthRef.current / duration));
    setPxPerSec(fit);
  };

  const activeEqTrack = eqPopover ? tracks.find((t) => t.id === eqPopover.trackId) : null;
  const anySolo = tracks.some((t) => t.solo);
  const mixSilent =
    tracks.length === 0 || !tracks.some((t) => (anySolo ? t.solo : !t.muted) && audioDataMapRef.current.has(t.id));
  const hasUserEditedChords = timeline.chords.some((c) => c.userEdited);

  return (
    <div
      className="app-shell"
      onDragOver={(e) => {
        e.preventDefault();
        if (!hasProject && e.dataTransfer.types.includes('Files')) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget === null) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void handleImportFile(file);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={AUDIO_INPUT_ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={projectInputRef}
        type="file"
        accept={PROJECT_INPUT_ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={locateAudioInputRef}
        type="file"
        accept={AUDIO_INPUT_ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleLocateMissingAudio(f);
          e.target.value = '';
        }}
      />

      <TopToolbar
        hasProject={hasProject}
        hasAudio={hasAudio}
        hasStems={tracks.some((t) => t.role !== 'original')}
        hasChords={timeline.chords.length > 0}
        projectId={projectId}
        songTitle={songTitle}
        hasUnsavedFileChanges={hasUnsavedFileChanges}
        hasFileHandle={Boolean(fileHandle)}
        recentProjects={recentProjects}
        grid={timeline.grid}
        songKey={timeline.key}
        canUndo={canUndo(history)}
        canRedo={canRedo(history)}
        busy={Boolean(job) || savingProject}
        onImportAudioClick={() => void handleOpenClick('audio')}
        onOpenProjectClick={() => void handleOpenClick('project')}
        onSaveProject={handleSaveShortcutOrClick}
        onSaveAsProject={handleSaveAsProject}
        onOpenRecentProject={(id) => void handleOpenRecentProject(id)}
        onCloseProject={() => void handleCloseProject()}
        onOpenSplit={() => setShowSplitModal(true)}
        onOpenAnalyze={() => setShowAnalyzeModal(true)}
        onOpenChordSheet={handleOpenChordSheet}
        onOpenExportAudio={() => setShowExportModal(true)}
        onOpenTempo={(rect) => {
          setKeyPopoverRect(null);
          setTempoPopoverRect(rect);
        }}
        onOpenKey={(rect) => {
          setTempoPopoverRect(null);
          setKeyPopoverRect(rect);
        }}
        onOpenSettings={() => setShowSettingsModal(true)}
        onUndo={() => setHistory((h) => undoState(h))}
        onRedo={() => setHistory((h) => redoState(h))}
      />

      {job && (
        <div className="job-banner">
          <strong>{job.label}</strong>
          <div className="job-bar-track">
            <div className="job-bar-fill" style={{ width: `${Math.round(job.progress * 100)}%` }} />
          </div>
          <span style={{ color: 'var(--text-1)' }}>{job.detail}</span>
          {job.cpuHint && (
            <span style={{ color: '#fdba74', fontSize: 12 }}>
              Running on CPU (slower) · Chrome or Edge recommended for GPU
            </span>
          )}
          <button
            className="btn"
            style={{ marginLeft: 'auto', padding: '2px 8px' }}
            onClick={() => activeJobCancelRef.current?.()}
          >
            <X size={12} /> Cancel
          </button>
        </div>
      )}

      {missingAudioFilename && hasProject && (
        <div className="job-banner" style={{ background: '#2d2415', borderBottomColor: '#6b5122' }}>
          <span style={{ color: '#fcd34d' }}>
            Audio file not embedded ({missingAudioFilename}). Your chords and sections are still editable.
          </span>
          <button
            className="btn"
            style={{ marginLeft: 'auto', padding: '2px 9px' }}
            onClick={() => locateAudioInputRef.current?.click()}
          >
            Locate Audio…
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="job-banner" style={{ background: '#331c1c', borderBottomColor: '#6b2828' }}>
          <span style={{ color: '#fca5a5' }}>{errorMessage}</span>
          <button
            className="btn"
            style={{ marginLeft: 'auto', padding: '2px 8px' }}
            onClick={() => setErrorMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {!hasProject ? (
        <div className="empty-state">
          <div className="welcome-hero">
            <BrandIcon size={44} />
            <h1>ChordWave</h1>
            <p>Learn any song by ear. Split it into stems, transcribe the chords, and practice at your own pace.</p>
          </div>

          <button
            className={`welcome-drop${dragActive ? ' is-active' : ''}`}
            onClick={() => void handleOpenClick('audio')}
          >
            <span className="welcome-drop-icon">
              <Upload size={20} />
            </span>
            <strong>Import a song</strong>
            <span className="welcome-drop-hint welcome-drop-hint-mouse">
              Drop an audio file here, or click to browse
            </span>
            <span className="welcome-drop-hint welcome-drop-hint-touch">Tap to choose an audio file</span>
            <span className="welcome-drop-formats">MP3 · M4A · WAV · FLAC · OGG</span>
          </button>

          <button className="welcome-link" onClick={() => void handleOpenClick('project')}>
            or open a .chordwave project
          </button>

          {recentProjects.length > 0 && (
            <div className="recent-projects-panel">
              <div className="recent-projects-header">
                <Clock size={12} /> Recent Projects (Auto-Saved in Browser)
              </div>
              <div className="recent-projects-list">
                {recentProjects.map((p) => (
                  <div
                    key={p.id}
                    className="recent-project-row"
                    onClick={() => void handleOpenRecentProject(p.id)}
                  >
                    <div className="recent-project-main">
                      <strong>{p.title}</strong>
                      <span className="recent-project-meta">
                        {p.duration > 0 ? fmtShortDuration(p.duration) : '—'}
                        {p.bpm ? ` · ${p.bpm} BPM` : ''}
                        {p.chordCount > 0 ? ` · ${p.chordCount} chords` : ''}
                        {p.stemCount > 0 ? ` · ${p.stemCount} stems` : ''}
                      </span>
                    </div>
                    <button
                      className="track-del-btn"
                      title="Delete from local browser library"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await deleteProject(p.id);
                        void refreshRecentProjects();
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <ul className="welcome-features">
            {WELCOME_FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title}>
                <Icon size={16} />
                <div>
                  <strong>{title}</strong>
                  <span>{text}</span>
                </div>
              </li>
            ))}
          </ul>

          <p className="welcome-privacy">
            <Lock size={11} /> Everything runs in your browser. Your audio never leaves your device.
          </p>

          <div className="welcome-footer-links">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="welcome-footer-link"
            >
              <GitHubIcon size={12} />
              <span>Open source on GitHub</span>
            </a>
            <span className="welcome-footer-sep" aria-hidden="true">·</span>
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="welcome-footer-link welcome-footer-donate"
            >
              <Heart size={12} />
              <span>Donate</span>
            </a>
          </div>
        </div>
      ) : (
        <TimelineView
          duration={duration}
          pxPerSec={pxPerSec}
          playhead={playhead}
          followPlayheadSeq={followPlayheadSeq}
          isPlaying={isPlaying}
          playheadFollow={settings.playheadFollow}
          grid={timeline.grid}
          songKey={timeline.key}
          sections={timeline.sections}
          chords={timeline.chords}
          sectionsColor={sectionsColor}
          chordsColor={chordsColor}
          tracks={tracks}
          peaksMap={peaksMap}
          region={region}
          loopEnabled={loopEnabled}
          selectedChordIds={selectedChordIds}
          selectedSectionIds={selectedSectionIds}
          onChangeSectionsColor={setSectionsColor}
          onChangeChordsColor={setChordsColor}
          onSeek={(t) => engineRef.current?.seek(t)}
          onRegionChange={handleRegionChange}
          onUpdateTrack={(id, patch) =>
            setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)))
          }
          onSoloAlone={(id) =>
            setTracks((prev) => prev.map((t) => ({ ...t, solo: t.id === id })))
          }
          onDeleteTrack={(id) => {
            engineRef.current?.removeTrack(id);
            audioDataMapRef.current.delete(id);
            setTracks((prev) => prev.filter((t) => t.id !== id));
            setPeaksMap((prev) => {
              const next = new Map(prev);
              next.delete(id);
              return next;
            });
          }}
          onOpenEQ={(trackId, rect) => setEqPopover({ trackId, rect })}
          onAddSection={handleAddSection}
          onAddChord={handleAddChord}
          onCreateSectionFromChords={handleCreateSectionFromChords}
          onMergeChords={handleMergeChords}
          onMergeSections={handleMergeSections}
          onDeleteChords={handleDeleteChords}
          onDeleteSections={handleDeleteSections}
          onSelectSection={handleSelectSection}
          onSelectChord={handleSelectChord}
          onEditSection={(marker, rect) => {
            setSelectedSectionIds(new Set([marker.id]));
            lastSelectedSectionIdRef.current = marker.id;
            setSelectedChordIds(new Set());
            lastSelectedChordIdRef.current = null;
            setChordPopover(null);
            setSectionPopover({ marker, rect });
          }}
          onEditChord={(marker, rect) => {
            setSelectedChordIds(new Set([marker.id]));
            lastSelectedChordIdRef.current = marker.id;
            setSelectedSectionIds(new Set());
            lastSelectedSectionIdRef.current = null;
            setSectionPopover(null);
            setChordPopover({ marker, rect });
          }}
          onResizeStart={() => {
            setHistory((h) => pushUndoState(h, h.present));
          }}
          onResizeSection={(id, edge, t, shared) => {
            const snapped = snapTimeToGrid(t, timeline.grid, 0.06);
            setHistory((h) => ({
              ...h,
              present: {
                ...h.present,
                sections: resizeMarkerEdge(h.present.sections, id, edge, snapped, duration, shared),
              },
            }));
          }}
          onResizeChord={(id, edge, t, shared) => {
            const snapped = snapTimeToGrid(t, timeline.grid, 0.06);
            setHistory((h) => ({
              ...h,
              present: {
                ...h.present,
                chords: resizeMarkerEdge(h.present.chords, id, edge, snapped, duration, shared).map((c) =>
                  c.id === id ? { ...c, userEdited: true } : c
                ),
              },
            }));
          }}
          onMoveSection={(id, deltaSec, free) => {
            setHistory((h) => {
              const base = h.past.length > 0 ? h.past[h.past.length - 1] : h.present;
              return {
                ...h,
                present: {
                  ...h.present,
                  sections: moveMarker(base.sections, id, deltaSec, duration, base.grid, free),
                },
              };
            });
          }}
          onMoveChord={(id, deltaSec, free) => {
            setHistory((h) => {
              const base = h.past.length > 0 ? h.past[h.past.length - 1] : h.present;
              return {
                ...h,
                present: {
                  ...h.present,
                  chords: moveMarker(base.chords, id, deltaSec, duration, base.grid, free).map((c) =>
                    c.id === id ? { ...c, userEdited: true } : c
                  ),
                },
              };
            });
          }}
          onMoveBarLine={(beatIdx, newTime, shiftSubsequent) => {
            setHistory((h) => {
              const base = h.past.length > 0 ? h.past[h.past.length - 1] : h.present;
              if (!base.grid) return h;
              return {
                ...h,
                present: {
                  ...h.present,
                  grid: moveBarLine(base.grid, beatIdx, newTime, duration, shiftSubsequent),
                },
              };
            });
          }}
          onSetBarOneAtTime={(time) => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: prev.grid ? setBarOneAtTime(prev.grid, time) : null,
              }));
            }
          }}
          onHalveTempo={() => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: prev.grid ? scaleGridTempo(prev.grid, 0.5, duration) : null,
              }));
            }
          }}
          onDoubleTempo={() => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: prev.grid ? scaleGridTempo(prev.grid, 2, duration) : null,
              }));
            }
          }}
          onChangeMeter={(m) => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: prev.grid ? changeGridMeter(prev.grid, m) : null,
              }));
            }
          }}
          onOpenSplit={() => setShowSplitModal(true)}
          onZoomChange={setPxPerSec}
          onViewportWidthChange={(w) => {
            viewportWidthRef.current = w;
          }}
        />
      )}

      <BottomTransportBar
        hasAudio={hasAudio}
        isPlaying={isPlaying}
        playhead={playhead}
        duration={duration}
        region={region}
        loopEnabled={loopEnabled}
        hasGrid={Boolean(timeline.grid)}
        metronomeEnabled={metronomeEnabled}
        masterVolume={masterVolume}
        masterMuted={masterMuted}
        rate={rate}
        semitones={semitones}
        cents={cents}
        pxPerSec={pxPerSec}
        onMasterVolumeChange={(v) => {
          setMasterVolume(v);
          if (v > 0 && masterMuted) setMasterMuted(false);
        }}
        onToggleMasterMute={() => setMasterMuted((m) => !m)}
        onRateChange={setRate}
        onSemitonesChange={setSemitones}
        onCentsChange={setCents}
        onHome={handleHome}
        onTogglePlay={handleTogglePlay}
        onToggleLoop={handleToggleLoop}
        onToggleMetronome={() => setMetronomeEnabled((v) => !v)}
        onSeek={handleScrubSeek}
        onZoomChange={setPxPerSec}
        onZoomFit={handleZoomFit}
      />

      {tempoPopoverRect && (
        <TempoPopover
          grid={timeline.grid}
          anchorRect={tempoPopoverRect}
          onApplyTempo={handleApplyTempo}
          onHalve={() => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: scaleGridTempo(prev.grid!, 0.5, duration),
              }));
            }
          }}
          onDouble={() => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: scaleGridTempo(prev.grid!, 2, duration),
              }));
            }
          }}
          onChangeMeter={(m) => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: changeGridMeter(prev.grid!, m),
              }));
            }
          }}
          onSetBarOneAtPlayhead={() => {
            if (timeline.grid) {
              commitTimeline((prev) => ({
                ...prev,
                grid: setBarOneAtTime(prev.grid!, playhead),
              }));
            }
          }}
          onClose={() => setTempoPopoverRect(null)}
        />
      )}

      {keyPopoverRect && (
        <KeyPopover
          songKey={timeline.key}
          anchorRect={keyPopoverRect}
          onChangeKey={handleChangeKey}
          onClose={() => setKeyPopoverRect(null)}
        />
      )}

      {chordPopover && (
        <ChordPopover
          key={chordPopover.marker.id}
          marker={chordPopover.marker}
          isNew={chordPopover.isNew}
          useFlats={prefersFlats(timeline.key)}
          anchorRect={chordPopover.rect}
          onSave={handleSaveChord}
          onDelete={(id) => {
            commitTimeline((prev) => ({
              ...prev,
              chords: deleteMarkerLeavingGap(prev.chords, id),
            }));
            setSelectedChordIds((prev) => {
              const next = new Set(prev);
              next.delete(id);
              return next;
            });
          }}
          onClose={() => setChordPopover(null)}
        />
      )}

      {sectionPopover && (
        <SectionPopover
          key={sectionPopover.marker.id}
          marker={sectionPopover.marker}
          isNew={sectionPopover.isNew}
          defaultColor={sectionsColor}
          anchorRect={sectionPopover.rect}
          onSave={handleSaveSection}
          onDelete={(id) => {
            commitTimeline((prev) => ({
              ...prev,
              sections: deleteMarkerLeavingGap(prev.sections, id),
            }));
            setSelectedSectionIds((prev) => {
              const next = new Set(prev);
              next.delete(id);
              return next;
            });
          }}
          onClose={() => setSectionPopover(null)}
        />
      )}

      {eqPopover && activeEqTrack && (
        <EQPopover
          trackName={activeEqTrack.name}
          eq={activeEqTrack.eq}
          anchorRect={eqPopover.rect}
          onChange={(eq) =>
            setTracks((prev) => prev.map((t) => (t.id === activeEqTrack.id ? { ...t, eq } : t)))
          }
          onClose={() => setEqPopover(null)}
        />
      )}

      {showSplitModal && (
        <SplitModal
          hasStems={tracks.some((t) => t.role !== 'original')}
          webgpuFallback={webgpuFallback}
          onStart={handleStartSplit}
          onClose={() => setShowSplitModal(false)}
        />
      )}

      {showAnalyzeModal && (
        <AnalyzeModal
          tracks={tracks}
          grid={timeline.grid}
          hasChords={timeline.chords.length > 0}
          hasUserEditedChords={hasUserEditedChords}
          region={region}
          loopEnabled={loopEnabled}
          onStart={handleStartAnalyze}
          onClose={() => setShowAnalyzeModal(false)}
        />
      )}

      {showExportModal && (
        <ExportModal
          defaultFilename={songTitle || 'chordwave-export'}
          region={region}
          mixSilent={mixSilent}
          exporting={exporting}
          onExport={handleExportAudio}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {showSaveModal && (
        <SaveProjectModal
          defaultTitle={songTitle || 'Untitled'}
          originalBlob={originalBlobRef.current}
          stemCount={tracks.filter((t) => t.role !== 'original').length}
          duration={duration}
          saving={savingProject}
          saveDetail={saveDetail}
          onSave={(opts) => void handleSaveProjectToDisk(opts)}
          onClose={() => setShowSaveModal(false)}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          settings={settings}
          onChange={setSettings}
          onProjectsCleared={() => void refreshRecentProjects()}
          onClose={() => setShowSettingsModal(false)}
        />
      )}
    </div>
  );
};
