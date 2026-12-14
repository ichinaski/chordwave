import React, { useEffect, useRef, useState } from 'react';
import { GitMerge, Plus, Trash2 } from 'lucide-react';
import { WaveformPeaks } from '../audio/waveform';
import { formatChord, prefersFlats } from '../model/chord';
import { formatMeter } from '../model/gridEdit';
import { PlayheadFollowMode } from '../model/settings';
import {
  computeEdgeAutoScrollPx,
  computePlayheadScrollTarget,
  effectiveMarkerEnd,
  hitTestRegion,
  moveRegion,
  resizeRegion,
  snapTimeToGrid,
} from '../model/timelineRules';
import {
  BarGrid,
  ChannelIsolation,
  ChordMarker,
  DEFAULT_ORIGINAL_HEIGHT,
  KeySignature,
  MAX_TRACK_HEIGHT,
  MIN_TRACK_HEIGHT,
  SectionMarker,
  SelectionRegion,
  TrackState,
} from '../model/types';
import { ContextMenu, ContextMenuItem } from './ContextMenu';
import {
  cancelPendingLongPress,
  isTouchPress,
  openTouchContextMenu,
  pressHandlers,
  trackDrag,
} from './pointerInput';
import { TrackHeader } from './TrackHeader';

const LANE_COLORS = [
  '#40C8E0', // Teal
  '#5E5CE6', // Indigo
  '#60a5fa', // Blue
  '#BF5AF2', // Purple
  '#FF375F', // Pink
  '#FF9F0A', // Orange
  '#32D74B', // Green
  '#98989D', // Grey
];

interface TimelineViewProps {
  duration: number;
  pxPerSec: number;
  playhead: number;
  followPlayheadSeq?: number;
  isPlaying: boolean;
  playheadFollow: PlayheadFollowMode;
  grid: BarGrid | null;
  songKey: KeySignature | null;
  sections: readonly SectionMarker[];
  chords: readonly ChordMarker[];
  sectionsColor: string;
  chordsColor: string;
  tracks: readonly TrackState[];
  peaksMap: ReadonlyMap<string, WaveformPeaks>;
  region: SelectionRegion | null;
  loopEnabled: boolean;
  selectedChordIds: ReadonlySet<string>;
  selectedSectionIds: ReadonlySet<string>;
  onChangeSectionsColor: (color: string) => void;
  onChangeChordsColor: (color: string) => void;
  onSeek: (time: number) => void;
  onRegionChange: (region: SelectionRegion | null, autoLoop?: boolean) => void;
  onUpdateTrack: (id: string, patch: Partial<TrackState>) => void;
  onSoloAlone: (id: string) => void;
  onDeleteTrack: (id: string) => void;
  onOpenEQ: (id: string, rect: DOMRect) => void;
  onAddSection: (opts?: { atTime?: number; fromRegion?: boolean }) => void;
  onAddChord: (opts?: { atTime?: number; fromRegion?: boolean }) => void;
  onCreateSectionFromChords: (ids?: ReadonlySet<string>) => void;
  onMergeChords: (ids?: ReadonlySet<string>) => void;
  onMergeSections: (ids?: ReadonlySet<string>) => void;
  onDeleteChords: (ids?: ReadonlySet<string>) => void;
  onDeleteSections: (ids?: ReadonlySet<string>) => void;
  onSelectSection: (id: string, opts: { shift: boolean; meta: boolean }) => void;
  onSelectChord: (id: string, opts: { shift: boolean; meta: boolean }) => void;
  onEditSection: (marker: SectionMarker, rect: DOMRect) => void;
  onEditChord: (marker: ChordMarker, rect: DOMRect) => void;
  onResizeStart: () => void;
  onResizeSection: (id: string, edge: 'start' | 'end', time: number, shared: boolean) => void;
  onResizeChord: (id: string, edge: 'start' | 'end', time: number, shared: boolean) => void;
  onMoveSection: (id: string, deltaSec: number, free: boolean) => void;
  onMoveChord: (id: string, deltaSec: number, free: boolean) => void;
  onMoveBarLine: (beatIdx: number, newTime: number, shiftSubsequent: boolean) => void;
  onSetBarOneAtTime: (time: number) => void;
  onHalveTempo: () => void;
  onDoubleTempo: () => void;
  onChangeMeter: (beatsPerBar: number) => void;
  onOpenSplit: () => void;
  onZoomChange: (pxPerSec: number) => void;
  onViewportWidthChange?: (width: number) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(94, 92, 230, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const STEREO_MIN_HEIGHT = 104;

const WaveformCanvas: React.FC<{
  peaks: WaveformPeaks | undefined;
  pxPerSec: number;
  totalWidth: number;
  viewStart: number;
  viewWidth: number;
  height: number;
  color: string;
  dimmed: boolean;
  isolation: ChannelIsolation;
}> = ({ peaks, pxPerSec, totalWidth, viewStart, viewWidth, height, color, dimmed, isolation }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const overscan = 256;
  const startPx = Math.max(0, Math.floor(viewStart - overscan));
  const endPx = Math.min(totalWidth, Math.ceil(viewStart + viewWidth + overscan));
  const drawW = Math.max(1, Math.min(4096, endPx - startPx));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.floor(drawW * dpr));
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, drawW, height);

    const buckets = peaks.buckets;
    const peaksPerSec = peaks.peaksPerSec;
    const maxAudioX = Math.min(drawW, Math.ceil(peaks.duration * pxPerSec - startPx));
    if (maxAudioX <= 0) return;

    const isStereo = height >= STEREO_MIN_HEIGHT;
    const colW = 1.5;
    const colCount = Math.ceil(maxAudioX / colW);

    // Exact time-indexed peak aggregation (strict [b0, b1) exclusive upper bound)
    // so transients align to the exact pixel with bar lines.
    const drawChannel = (arr: Float32Array, midY: number, halfH: number, isMuted: boolean) => {
      ctx.fillStyle = isMuted ? '#6b7280' : color;
      ctx.globalAlpha = isMuted ? 0.28 : 0.82;

      for (let i = 0; i < colCount; i++) {
        const x = i * colW;
        const w = Math.min(colW, maxAudioX - x);
        if (w <= 0) break;
        const t0 = (startPx + x) / pxPerSec;
        const t1 = (startPx + x + colW) / pxPerSec;
        const b0 = Math.max(0, Math.min(buckets - 1, Math.floor(t0 * peaksPerSec)));
        const b1 = Math.max(b0 + 1, Math.min(buckets, Math.ceil(t1 * peaksPerSec)));
        let p = 0;
        for (let b = b0; b < b1; b++) {
          if (arr[b] > p) p = arr[b];
        }
        if (p > 0.002) {
          const h = Math.max(0.75, p * halfH);
          ctx.fillRect(x, midY - h, w, h * 2);
        } else {
          ctx.fillRect(x, midY - 0.5, w, 1);
        }
      }
      ctx.globalAlpha = 1;
    };

    if (isStereo) {
      const half = height / 4 - 3;
      drawChannel(peaks.left, height / 4, half, dimmed || isolation === 'right');
      drawChannel(peaks.right, (height * 3) / 4, half, dimmed || isolation === 'left');
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, height / 2 - 0.25, maxAudioX, 0.5);
    } else {
      const src =
        isolation === 'left' ? peaks.left : isolation === 'right' ? peaks.right : peaks.mix;
      drawChannel(src, height / 2, height / 2 - 4, dimmed);
    }
  }, [peaks, pxPerSec, startPx, drawW, height, color, dimmed, isolation]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        left: startPx,
        top: 0,
        width: drawW,
        height,
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
};

export const TimelineView: React.FC<TimelineViewProps> = ({
  duration,
  pxPerSec,
  playhead,
  followPlayheadSeq = 0,
  isPlaying,
  playheadFollow,
  grid,
  songKey,
  sections,
  chords,
  sectionsColor,
  chordsColor,
  tracks,
  peaksMap,
  region,
  loopEnabled,
  selectedChordIds,
  selectedSectionIds,
  onChangeSectionsColor,
  onChangeChordsColor,
  onSeek,
  onRegionChange,
  onUpdateTrack,
  onSoloAlone,
  onDeleteTrack,
  onOpenEQ,
  onAddSection,
  onAddChord,
  onCreateSectionFromChords,
  onMergeChords,
  onMergeSections,
  onDeleteChords,
  onDeleteSections,
  onSelectSection,
  onSelectChord,
  onEditSection,
  onEditChord,
  onResizeStart,
  onResizeSection,
  onResizeChord,
  onMoveSection,
  onMoveChord,
  onMoveBarLine,
  onSetBarOneAtTime,
  onHalveTempo,
  onDoubleTempo,
  onChangeMeter,
  onOpenSplit,
  onZoomChange,
  onViewportWidthChange,
}) => {
  const lanesRef = useRef<HTMLDivElement | null>(null);
  const headersRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const manualScrollPausedRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const edgeDragCleanupRef = useRef<(() => void) | null>(null);
  // True while a touch long-press is selecting a loop region, so touchmove stops scrolling the lanes
  const touchSelectingRef = useRef(false);

  const [viewport, setViewport] = useState({ scrollLeft: 0, width: 1200, height: 500 });
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [laneColorPicker, setLaneColorPicker] = useState<{ kind: 'sections' | 'chords'; rect: DOMRect } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  const onViewportWidthChangeRef = useRef(onViewportWidthChange);
  onViewportWidthChangeRef.current = onViewportWidthChange;
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const playheadFollowRef = useRef(playheadFollow);
  playheadFollowRef.current = playheadFollow;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  useEffect(() => () => edgeDragCleanupRef.current?.(), []);

  // Registered up front and non-passive so it can stop the scroll once a touch region selection starts
  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (touchSelectingRef.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  }, []);

  // Non-passive wheel listener so Ctrl/Meta+wheel (and trackpad pinch) can preventDefault() cleanly
  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const curPx = pxPerSecRef.current;
        const rect = el.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorTime = (cursorX + el.scrollLeft) / curPx;
        const factor = Math.exp(-e.deltaY * 0.008);
        const nextPx = Math.max(8, Math.min(200, curPx * factor));
        if (Math.abs(nextPx - curPx) < 0.05) return;
        onZoomChangeRef.current(nextPx);
        requestAnimationFrame(() => {
          if (lanesRef.current) {
            lanesRef.current.scrollLeft = Math.max(0, cursorTime * nextPx - cursorX);
          }
        });
        return;
      }
      if (isPlayingRef.current) manualScrollPausedRef.current = true;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const syncSize = () => {
      const w = el.clientWidth || 1200;
      const h = el.clientHeight || 500;
      setViewport((prev) =>
        prev.width === w && prev.height === h && prev.scrollLeft === el.scrollLeft
          ? prev
          : { scrollLeft: el.scrollLeft, width: w, height: h }
      );
      onViewportWidthChangeRef.current?.(w);
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!laneColorPicker) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLaneColorPicker(null);
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [laneColorPicker]);

  useEffect(() => {
    if (isPlaying) {
      manualScrollPausedRef.current = false;
    }
  }, [isPlaying]);

  const scrollToPlayhead = (targetPlayhead: number, mode: PlayheadFollowMode, curPxPerSec: number) => {
    const el = lanesRef.current;
    if (!el) return;
    const target = computePlayheadScrollTarget(
      targetPlayhead * curPxPerSec,
      el.scrollLeft,
      el.clientWidth,
      el.scrollWidth,
      mode
    );
    if (target !== null) {
      programmaticScrollRef.current = true;
      el.scrollLeft = target;
    }
  };

  useEffect(() => {
    if (!isPlaying || playheadFollow === 'off' || manualScrollPausedRef.current) return;
    scrollToPlayhead(playhead, playheadFollow, pxPerSec);
  }, [playhead, isPlaying, playheadFollow, pxPerSec]);

  useEffect(() => {
    if (!followPlayheadSeq || playheadFollowRef.current === 'off') return;
    manualScrollPausedRef.current = false;
    scrollToPlayhead(playheadRef.current, playheadFollowRef.current, pxPerSecRef.current);
  }, [followPlayheadSeq]);

  const totalWidth = Math.max(viewport.width, Math.ceil(duration * pxPerSec));
  const useFlats = prefersFlats(songKey);
  const anySolo = tracks.some((t) => t.solo);

  // When only the original track is present, it expands to fill the available vertical space
  const TOP_LANES_HEIGHT = 28 + 30 + 38; // ruler + sections + chords = 96px
  const singleOriginalFills = tracks.length === 1;
  const resolvedHeightFor = (track: TrackState): number => {
    if (singleOriginalFills) {
      return Math.max(DEFAULT_ORIGINAL_HEIGHT, viewport.height - TOP_LANES_HEIGHT - 2);
    }
    return Math.max(MIN_TRACK_HEIGHT, Math.min(MAX_TRACK_HEIGHT, track.height));
  };

  const clientXToTime = (clientX: number): number => {
    const el = lanesRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft;
    return Math.max(0, Math.min(duration, x / pxPerSec));
  };

  const handleTimelineHover = (e: React.MouseEvent) => {
    const t = clientXToTime(e.clientX);
    const hit = hitTestRegion(t, region, pxPerSec, 7);
    if (hit === 'start' || hit === 'end') setHoverCursor('ew-resize');
    else if (hit === 'interior') setHoverCursor('grab');
    else setHoverCursor('default');
  };

  // Mouse: drag selects or edits the loop region, click seeks.
  // Touch: swipe scrolls, tap seeks, and press-and-hold then drag selects or edits the region.
  // A hold lifted without dragging opens the lane's context menu (the Bars lane has one).
  const handleRegionGestureDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const touch = isTouchPress(e);
    if (!touch) manualScrollPausedRef.current = false;
    const startX = e.clientX;
    const startY = e.clientY;
    const pressTarget = e.target as Element;
    const startT = clientXToTime(e.clientX);
    const hit = hitTestRegion(startT, region, pxPerSec, touch ? 16 : 7);
    const initialRegion = region ? { ...region } : null;
    let dragged = false;
    let armed = !touch;
    let abandoned = false;
    let armTimer: number | null = null;

    const endTouchSelect = () => {
      if (armTimer !== null) window.clearTimeout(armTimer);
      armTimer = null;
      touchSelectingRef.current = false;
    };
    if (touch) {
      armTimer = window.setTimeout(() => {
        armTimer = null;
        armed = true;
        touchSelectingRef.current = true;
        // The hold belongs to this gesture now; the menu opens on lift instead
        cancelPendingLongPress();
        navigator.vibrate?.(10);
      }, 350);
    }

    const onMove = (ev: MouseEvent) => {
      if (!armed) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 8) {
          // The finger is scrolling, not selecting
          abandoned = true;
          endTouchSelect();
        }
        return;
      }
      if (!dragged && Math.abs(ev.clientX - startX) <= 3) return;
      dragged = true;
      const curT = clientXToTime(ev.clientX);
      const free = ev.altKey;

      if ((hit === 'start' || hit === 'end') && initialRegion) {
        setHoverCursor('ew-resize');
        const next = resizeRegion(initialRegion, hit, curT, duration, grid, free);
        onRegionChange(next, false);
      } else if (hit === 'interior' && initialRegion) {
        setHoverCursor('grabbing');
        const next = moveRegion(initialRegion, curT - startT, duration, grid, free);
        onRegionChange(next, false);
      } else {
        setHoverCursor('crosshair');
        const a = free ? startT : snapTimeToGrid(startT, grid, 0.12);
        const b = free ? curT : snapTimeToGrid(curT, grid, 0.12);
        const rStart = Math.max(0, Math.min(a, b));
        const rEnd = Math.min(duration, Math.max(a, b));
        if (rEnd - rStart >= 0.05) {
          onRegionChange({ start: rStart, end: rEnd }, true);
        }
      }
    };

    trackDrag(e, onMove, (_ev, cancelled) => {
      const heldStill = touch && armed;
      endTouchSelect();
      setHoverCursor('default');
      if (dragged || cancelled || abandoned) return;
      // The Bars lane only has a menu once there is a tempo grid
      const hasMenu = grid !== null || !pressTarget.closest('.ruler-row');
      if (heldStill && hasMenu && openTouchContextMenu(pressTarget, startX, startY)) return;
      if (touch) manualScrollPausedRef.current = false;
      onSeek(startT);
    });
  };

  const isMarkerSelected = (kind: 'section' | 'chord', id: string) =>
    kind === 'section' ? selectedSectionIds.has(id) : selectedChordIds.has(id);

  const startEdgeDrag = (
    e: React.MouseEvent,
    kind: 'section' | 'chord',
    id: string,
    edge: 'start' | 'end'
  ) => {
    // On touch, only a selected marker's edges resize, so swipes over the lane still scroll
    if (isTouchPress(e) && !isMarkerSelected(kind, id)) return;
    e.preventDefault();
    e.stopPropagation();
    edgeDragCleanupRef.current?.();
    const shared = !e.metaKey;
    const startX = e.clientX;
    let lastClientX = e.clientX;
    let pushedUndo = false;
    let rafId: number | null = null;
    let lastFrameTime = 0;
    let scrollCarry = 0;

    const applyResizeAtClientX = (clientX: number) => {
      const t = clientXToTime(clientX);
      if (kind === 'section') onResizeSection(id, edge, t, shared);
      else onResizeChord(id, edge, t, shared);
    };

    const tickAutoScroll = (now: number) => {
      rafId = null;
      const el = lanesRef.current;
      if (!el || !pushedUndo) return;
      const dtSec = lastFrameTime > 0 ? (now - lastFrameTime) / 1000 : 1 / 60;
      lastFrameTime = now;

      const rect = el.getBoundingClientRect();
      const deltaPx = computeEdgeAutoScrollPx(lastClientX, rect.left, rect.right, dtSec);
      if (deltaPx !== 0) {
        scrollCarry += deltaPx;
        const stepPx = scrollCarry > 0 ? Math.floor(scrollCarry) : Math.ceil(scrollCarry);
        if (stepPx !== 0) {
          scrollCarry -= stepPx;
          const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
          const prevScroll = el.scrollLeft;
          const nextScroll = Math.max(0, Math.min(maxScroll, prevScroll + stepPx));
          if (nextScroll !== prevScroll) {
            el.scrollLeft = nextScroll;
            applyResizeAtClientX(lastClientX);
          }
        }
        rafId = requestAnimationFrame(tickAutoScroll);
      } else {
        scrollCarry = 0;
        lastFrameTime = 0;
      }
    };

    const ensureAutoScrollLoop = () => {
      const el = lanesRef.current;
      if (!el || !pushedUndo || rafId !== null) return;
      const rect = el.getBoundingClientRect();
      if (computeEdgeAutoScrollPx(lastClientX, rect.left, rect.right, 1 / 60) !== 0) {
        lastFrameTime = 0;
        rafId = requestAnimationFrame(tickAutoScroll);
      }
    };

    const onMove = (ev: MouseEvent) => {
      lastClientX = ev.clientX;
      if (!pushedUndo && Math.abs(ev.clientX - startX) >= 2) {
        pushedUndo = true;
        suppressNextClickRef.current = true;
        onResizeStart();
      }
      if (!pushedUndo) return;
      applyResizeAtClientX(ev.clientX);
      ensureAutoScrollLoop();
    };

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopTracking();
      if (edgeDragCleanupRef.current === cleanup) {
        edgeDragCleanupRef.current = null;
      }
    };

    const onUp = () => {
      cleanup();
      if (pushedUndo) {
        setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
    };

    const stopTracking = trackDrag(e, onMove, onUp);
    edgeDragCleanupRef.current = cleanup;
  };

  const startTrackLaneResize = (e: React.MouseEvent, track: TrackState, currentHeight: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(
        MIN_TRACK_HEIGHT,
        Math.min(MAX_TRACK_HEIGHT, Math.round(currentHeight + (ev.clientY - startY)))
      );
      onUpdateTrack(track.id, { height: next });
    };
    trackDrag(e, onMove);
  };

  const startMarkerMoveDrag = (
    e: React.MouseEvent,
    kind: 'section' | 'chord',
    id: string
  ) => {
    if (e.button !== 0) return;
    // On touch, only a selected marker moves (tap to select first), so swipes over the lane still scroll
    if (isTouchPress(e) && !isMarkerSelected(kind, id)) return;
    e.stopPropagation();
    const startX = e.clientX;
    const startT = clientXToTime(e.clientX);
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) <= 4) return;
      if (!moved) {
        moved = true;
        suppressNextClickRef.current = true;
        onResizeStart();
      }
      const curT = clientXToTime(ev.clientX);
      const delta = curT - startT;
      if (kind === 'section') onMoveSection(id, delta, ev.altKey);
      else onMoveChord(id, delta, ev.altKey);
    };

    trackDrag(e, onMove, () => {
      if (moved) {
        setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
    });
  };

  const startBarLineDrag = (e: React.MouseEvent, beatIdx: number) => {
    // Bar handles are too small to grab reliably by finger; touches fall through to the ruler
    if (e.button !== 0 || isTouchPress(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    let pushedUndo = false;

    const onMove = (ev: MouseEvent) => {
      if (!pushedUndo && Math.abs(ev.clientX - startX) >= 2) {
        pushedUndo = true;
        onResizeStart();
      }
      if (!pushedUndo) return;
      const t = clientXToTime(ev.clientX);
      onMoveBarLine(beatIdx, t, ev.altKey);
    };
    trackDrag(e, onMove);
  };

  const tickStepSec = pxPerSec >= 80 ? 1 : pxPerSec >= 35 ? 2 : pxPerSec >= 15 ? 5 : 10;
  const ticks: number[] = [];
  for (let t = 0; t <= duration; t += tickStepSec) {
    ticks.push(t);
  }

  const totalSelectedMarkers = selectedChordIds.size + selectedSectionIds.size;

  return (
    <div className="timeline-shell">
      {/* Left Fixed Headers Column */}
      <div
        className="headers-col"
        ref={headersRef}
        onScroll={(e) => {
          if (lanesRef.current) lanesRef.current.scrollTop = e.currentTarget.scrollTop;
        }}
      >
        <div className="lane-header lane-header-ruler">
          <span>Bars</span>
          {grid && <span style={{ color: 'var(--text-2)' }}>{formatMeter(grid.beatsPerBar)}</span>}
        </div>
        <div className="lane-header lane-header-sections">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <button
              className="track-color-bar"
              style={{ background: sectionsColor, height: 12 }}
              title="Change Sections lane color"
              onClick={(e) =>
                setLaneColorPicker({ kind: 'sections', rect: e.currentTarget.getBoundingClientRect() })
              }
            />
            <span>Sections</span>
          </div>
          <button
            className="mini-btn"
            title={region && loopEnabled ? 'Add Section from looped Region' : 'Add Section at Playhead'}
            onClick={() => onAddSection()}
          >
            <Plus size={12} />
          </button>
        </div>
        <div className="lane-header lane-header-chords">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <button
              className="track-color-bar"
              style={{ background: chordsColor, height: 12 }}
              title="Change Chords lane color"
              onClick={(e) =>
                setLaneColorPicker({ kind: 'chords', rect: e.currentTarget.getBoundingClientRect() })
              }
            />
            <span>Chords</span>
          </div>
          <button
            className="mini-btn"
            title={region && loopEnabled ? 'Add Chord from looped Region' : 'Add Chord at Playhead'}
            onClick={() => onAddChord()}
          >
            <Plus size={12} />
          </button>
        </div>
        {tracks.map((track) => {
          const isHeard = anySolo ? track.solo : !track.muted;
          const h = resolvedHeightFor(track);
          return (
            <TrackHeader
              key={track.id}
              track={track}
              height={h}
              isHeard={isHeard}
              canResize={!singleOriginalFills}
              onUpdate={onUpdateTrack}
              onResizeHeight={(id, nextHeight) => onUpdateTrack(id, { height: nextHeight })}
              onSoloAlone={onSoloAlone}
              onDelete={onDeleteTrack}
              onOpenEQ={onOpenEQ}
              onContextMenu={(tr, ev, startRename) => {
                const items: ContextMenuItem[] = [];
                if (tr.role === 'original') {
                  items.push({ label: 'Split into Stems…', onClick: onOpenSplit });
                  items.push({ label: '', separator: true });
                }
                items.push({ label: 'Rename Track', onClick: startRename });
                if (tr.role !== 'original') {
                  items.push({ label: '', separator: true });
                  items.push({ label: 'Delete Stem', danger: true, onClick: () => onDeleteTrack(tr.id) });
                }
                setContextMenu({ x: ev.clientX, y: ev.clientY, items });
              }}
            />
          );
        })}
      </div>

      {/* Right Scrollable Lanes Column */}
      <div
        className="lanes-col"
        ref={lanesRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (headersRef.current) headersRef.current.scrollTop = el.scrollTop;
          if (programmaticScrollRef.current) {
            programmaticScrollRef.current = false;
          } else if (isPlaying) {
            manualScrollPausedRef.current = true;
          }
          setViewport((v) =>
            Math.abs(v.scrollLeft - el.scrollLeft) > 24
              ? { ...v, scrollLeft: el.scrollLeft, width: el.clientWidth || v.width }
              : v
          );
        }}
      >
        <div className="timeline-content" style={{ width: totalWidth }}>
          {grid &&
            grid.beats.map((b, i) =>
              b.beatInBar === 1 ? (
                <div
                  key={`bar-line-${i}`}
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: b.time * pxPerSec,
                    width: 1,
                    background: 'rgba(255,255,255,0.11)',
                    pointerEvents: 'none',
                    zIndex: 1,
                  }}
                />
              ) : null
            )}

          <div
            className="ruler-row"
            style={{ cursor: hoverCursor }}
            onMouseMove={handleTimelineHover}
            {...pressHandlers(handleRegionGestureDown)}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!grid) return;
              const items: ContextMenuItem[] = [
                { label: 'Set Bar 1 at Playhead', onClick: () => onSetBarOneAtTime(playhead) },
                { label: '', separator: true },
                { label: 'Halve Tempo (÷2)', onClick: onHalveTempo },
                { label: 'Double Tempo (×2)', onClick: onDoubleTempo },
                { label: '', separator: true },
                ...[4, 3, 6, 2, 5].map((m) => ({
                  label: `Meter: ${formatMeter(m)}${grid.beatsPerBar === m ? ' ✓' : ''}`,
                  onClick: () => onChangeMeter(m),
                })),
              ];
              setContextMenu({ x: e.clientX, y: e.clientY, items });
            }}
          >
            {/* Logic Pro-style cycle bar on the Bars lane (yellow when Loop ON, subtle neutral when OFF) */}
            {region && region.end > region.start && (
              <div
                className={`cycle-bar ${loopEnabled ? 'looping' : ''}`}
                style={{
                  left: region.start * pxPerSec,
                  width: (region.end - region.start) * pxPerSec,
                }}
              />
            )}
            {grid
              ? grid.beats.map((b, beatIdx) => {
                  const x = b.time * pxPerSec;
                  if (b.beatInBar !== 1) {
                    const isHalfBar =
                      grid.beatsPerBar % 2 === 0 && b.beatInBar === grid.beatsPerBar / 2 + 1;
                    const inYellowCycle = Boolean(
                      region &&
                        loopEnabled &&
                        x >= region.start * pxPerSec &&
                        x < region.end * pxPerSec
                    );
                    return (
                      <div
                        key={`ruler-beat-${beatIdx}`}
                        style={{
                          position: 'absolute',
                          left: x,
                          bottom: 0,
                          height: isHalfBar ? 11 : 6,
                          width: 1,
                          background: inYellowCycle
                            ? isHalfBar
                              ? 'rgba(24,24,27,0.38)'
                              : 'rgba(24,24,27,0.24)'
                            : isHalfBar
                              ? 'rgba(255,255,255,0.24)'
                              : 'rgba(255,255,255,0.12)',
                          pointerEvents: 'none',
                          zIndex: 3,
                        }}
                      />
                    );
                  }
                  const inYellowCycle = Boolean(
                    region &&
                      loopEnabled &&
                      x + 4 >= region.start * pxPerSec &&
                      x + 4 < region.end * pxPerSec
                  );
                  return (
                    <React.Fragment key={`bar-${beatIdx}`}>
                      <div
                        className={`bar-drag-handle ${b.pinned ? 'pinned' : ''}`}
                        style={{ left: x - 4 }}
                        title={`Bar ${b.barIndex}: drag to align (Option/Alt-drag to shift later bars)`}
                        {...pressHandlers((ev) => startBarLineDrag(ev, beatIdx))}
                      />
                      {b.barIndex >= 1 && (
                        <span
                          style={{
                            position: 'absolute',
                            left: x + 4,
                            top: 7,
                            fontSize: 11,
                            fontWeight: 500,
                            color: inYellowCycle ? '#18181b' : 'var(--text-1)',
                            pointerEvents: 'none',
                            zIndex: 3,
                          }}
                        >
                          {b.barIndex}
                        </span>
                      )}
                    </React.Fragment>
                  );
                })
              : ticks.map((t) => {
                  const m = Math.floor(t / 60);
                  const s = Math.floor(t % 60);
                  const inYellowCycle = Boolean(
                    region &&
                      loopEnabled &&
                      t * pxPerSec + 4 >= region.start * pxPerSec &&
                      t * pxPerSec + 4 < region.end * pxPerSec
                  );
                  return (
                    <span
                      key={t}
                      style={{
                        position: 'absolute',
                        left: t * pxPerSec + 4,
                        top: 6,
                        fontSize: 10,
                        fontWeight: inYellowCycle ? 600 : 400,
                        color: inYellowCycle ? '#18181b' : 'var(--text-2)',
                        pointerEvents: 'none',
                        zIndex: 3,
                      }}
                    >
                      {m}:{String(s).padStart(2, '0')}
                    </span>
                  );
                })}
          </div>

          {/* Sections Lane — exact boundary alignment, lane color, click=select, drag=move, double-click=edit */}
          <div
            className="sections-row"
            onContextMenu={(e) => {
              e.preventDefault();
              const t = clientXToTime(e.clientX);
              const items: ContextMenuItem[] = [
                { label: 'Add Section Here', onClick: () => onAddSection({ atTime: t }) },
              ];
              if (region) {
                items.push({ label: 'New Section from Selection', onClick: () => onAddSection({ fromRegion: true }) });
              }
              setContextMenu({ x: e.clientX, y: e.clientY, items });
            }}
          >
            {sections.map((sec, idx) => {
              const end = effectiveMarkerEnd(sections, idx, duration);
              const left = sec.start * pxPerSec;
              const rawW = (end - sec.start) * pxPerSec;
              const width = Math.max(2, rawW - 1);
              const isSelected = selectedSectionIds.has(sec.id);
              const fillColor = sec.color || sectionsColor;
              return (
                <div
                  key={sec.id}
                  className={`marker-pill ${isSelected ? 'selected' : ''}`}
                  style={{
                    left,
                    width,
                    background: hexToRgba(fillColor, isSelected ? 0.55 : 0.32),
                    borderColor: hexToRgba(fillColor, isSelected ? 0.95 : 0.65),
                    color: '#eef0f4',
                    zIndex: isSelected ? 4 : 2,
                  }}
                  title={`${sec.name} (drag to move, double-click to edit)`}
                  {...pressHandlers((e) => startMarkerMoveDrag(e, 'section', sec.id))}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (suppressNextClickRef.current) return;
                    onSelectSection(sec.id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEditSection(sec, e.currentTarget.getBoundingClientRect());
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const targetIds = isSelected ? new Set(selectedSectionIds) : new Set([sec.id]);
                    if (!isSelected) onSelectSection(sec.id, { shift: false, meta: false });
                    const items: ContextMenuItem[] = [
                      { label: 'Rename Section…', onClick: () => onEditSection(sec, rect) },
                      {
                        label: 'Loop Section',
                        onClick: () => onRegionChange({ start: sec.start, end }, true),
                      },
                    ];
                    if (targetIds.size >= 2) {
                      items.push({ label: 'Merge Selected Sections', onClick: () => onMergeSections(targetIds) });
                    }
                    items.push({ label: '', separator: true });
                    items.push({ label: 'Delete', danger: true, onClick: () => onDeleteSections(targetIds) });
                    setContextMenu({ x: e.clientX, y: e.clientY, items });
                  }}
                >
                  <div
                    className="marker-edge marker-edge-left"
                    {...pressHandlers((e) => startEdgeDrag(e, 'section', sec.id, 'start'))}
                  />
                  <span className="marker-label">{sec.name}</span>
                  <div
                    className="marker-edge marker-edge-right"
                    {...pressHandlers((e) => startEdgeDrag(e, 'section', sec.id, 'end'))}
                  />
                </div>
              );
            })}
          </div>

          {/* Chords Lane — exact boundary alignment, lane color, click=select, drag=move, double-click=edit */}
          <div
            className="chords-row"
            onContextMenu={(e) => {
              e.preventDefault();
              const t = clientXToTime(e.clientX);
              const items: ContextMenuItem[] = [
                { label: 'Add Chord Here', onClick: () => onAddChord({ atTime: t }) },
              ];
              if (region) {
                items.push({ label: 'New Chord from Selection', onClick: () => onAddChord({ fromRegion: true }) });
              }
              setContextMenu({ x: e.clientX, y: e.clientY, items });
            }}
          >
            {chords.map((cm, idx) => {
              const end = effectiveMarkerEnd(chords, idx, duration);
              const left = cm.start * pxPerSec;
              const rawW = (end - cm.start) * pxPerSec;
              const width = Math.max(2, rawW - 1);
              const isSelected = selectedChordIds.has(cm.id);
              const label = formatChord(cm.chord, useFlats);
              return (
                <div
                  key={cm.id}
                  className={`marker-pill ${isSelected ? 'selected' : ''}`}
                  style={{
                    left,
                    width,
                    background: hexToRgba(chordsColor, isSelected ? 0.52 : 0.26),
                    borderColor: hexToRgba(chordsColor, isSelected ? 0.95 : 0.55),
                    color: '#eef0f4',
                    zIndex: isSelected ? 4 : 2,
                  }}
                  title={`${label} (click to select, drag to move, double-click to edit)`}
                  {...pressHandlers((e) => startMarkerMoveDrag(e, 'chord', cm.id))}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (suppressNextClickRef.current) return;
                    onSelectChord(cm.id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEditChord(cm, e.currentTarget.getBoundingClientRect());
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const targetIds = isSelected ? new Set(selectedChordIds) : new Set([cm.id]);
                    if (!isSelected) onSelectChord(cm.id, { shift: false, meta: false });
                    const items: ContextMenuItem[] = [
                      { label: 'Edit Chord…', onClick: () => onEditChord(cm, rect) },
                      {
                        label: 'Loop Chord',
                        onClick: () => onRegionChange({ start: cm.start, end }, true),
                      },
                      { label: 'New Section from Selected', onClick: () => onCreateSectionFromChords(targetIds) },
                    ];
                    if (targetIds.size >= 2) {
                      items.push({ label: 'Merge Selected Chords', onClick: () => onMergeChords(targetIds) });
                    }
                    items.push({ label: '', separator: true });
                    items.push({ label: 'Delete', danger: true, onClick: () => onDeleteChords(targetIds) });
                    setContextMenu({ x: e.clientX, y: e.clientY, items });
                  }}
                >
                  <div
                    className="marker-edge marker-edge-left"
                    {...pressHandlers((e) => startEdgeDrag(e, 'chord', cm.id, 'start'))}
                  />
                  <span className="marker-label">{label}</span>
                  <div
                    className="marker-edge marker-edge-right"
                    {...pressHandlers((e) => startEdgeDrag(e, 'chord', cm.id, 'end'))}
                  />
                </div>
              );
            })}
          </div>

          {/* Track Waveform Rows */}
          {tracks.map((track) => {
            const dimmed = anySolo ? !track.solo : track.muted;
            const h = resolvedHeightFor(track);
            return (
              <div
                key={track.id}
                className="waveform-row"
                style={{ height: h, cursor: hoverCursor }}
                onMouseMove={handleTimelineHover}
                {...pressHandlers(handleRegionGestureDown)}
              >
                <WaveformCanvas
                  peaks={peaksMap.get(track.id)}
                  pxPerSec={pxPerSec}
                  totalWidth={totalWidth}
                  viewStart={viewport.scrollLeft}
                  viewWidth={viewport.width}
                  height={h}
                  color={track.color}
                  dimmed={dimmed}
                  isolation={track.isolation}
                />
                {!singleOriginalFills && (
                  <div
                    className="track-resize-handle"
                    title="Drag to resize track height"
                    {...pressHandlers((e) => startTrackLaneResize(e, track, h))}
                  />
                )}
              </div>
            );
          })}

          {region && region.end > region.start && (
            <div
              className={`region-overlay ${loopEnabled ? 'looping' : ''}`}
              style={{
                left: region.start * pxPerSec,
                width: (region.end - region.start) * pxPerSec,
              }}
            />
          )}

          <div className="playhead-line" style={{ left: playhead * pxPerSec }} />
        </div>
      </div>

      {/* Lane Color Picker Popover */}
      {laneColorPicker && (
        <>
          <div className="popover-backdrop" onClick={() => setLaneColorPicker(null)} />
          <div
            className="popover-card"
            style={{
              top: laneColorPicker.rect.top,
              left: laneColorPicker.rect.right + 10,
              width: 184,
              padding: 10,
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-1)', fontWeight: 600 }}>
              {laneColorPicker.kind === 'sections' ? 'Sections Color' : 'Chords Color'}
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {LANE_COLORS.map((c) => {
                const current = laneColorPicker.kind === 'sections' ? sectionsColor : chordsColor;
                return (
                  <button
                    key={c}
                    onClick={() => {
                      if (laneColorPicker.kind === 'sections') onChangeSectionsColor(c);
                      else onChangeChordsColor(c);
                      setLaneColorPicker(null);
                    }}
                    style={{
                      width: 26,
                      height: 20,
                      borderRadius: 5,
                      background: c,
                      border: current === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                      cursor: 'pointer',
                    }}
                  />
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* Floating Marker Selection Strip (shown ONLY when chords/sections are selected — never for Region) */}
      {totalSelectedMarkers > 0 && (
        <div className="region-strip">
          {selectedChordIds.size > 0 && (
            <>
              <span className="region-strip-time">
                {selectedChordIds.size} {selectedChordIds.size === 1 ? 'chord' : 'chords'} selected
              </span>
              <button
                className="btn btn-primary"
                style={{ padding: '2px 9px', fontSize: 11 }}
                onClick={() => onCreateSectionFromChords()}
              >
                <Plus size={11} /> New Section
              </button>
              {selectedChordIds.size >= 2 && (
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => onMergeChords()}
                >
                  <GitMerge size={11} /> Merge
                </button>
              )}
              <button
                className="btn"
                style={{ padding: '2px 8px', fontSize: 11, color: '#f87171' }}
                onClick={() => onDeleteChords()}
              >
                <Trash2 size={11} /> Delete
              </button>
            </>
          )}

          {selectedSectionIds.size > 0 && selectedChordIds.size === 0 && (
            <>
              <span className="region-strip-time">
                {selectedSectionIds.size} {selectedSectionIds.size === 1 ? 'section' : 'sections'} selected
              </span>
              {selectedSectionIds.size >= 2 && (
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => onMergeSections()}
                >
                  <GitMerge size={11} /> Merge
                </button>
              )}
              <button
                className="btn"
                style={{ padding: '2px 8px', fontSize: 11, color: '#f87171' }}
                onClick={() => onDeleteSections()}
              >
                <Trash2 size={11} /> Delete
              </button>
            </>
          )}
        </div>
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
