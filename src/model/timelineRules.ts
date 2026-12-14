import { BarGrid, ChordMarker, SectionMarker, SelectionRegion } from './types';

export interface SpanMarker {
  id: string;
  start: number;
  end: number | null;
}

const MIN_MARKER_DURATION = 0.05;

/** Computes the effective end time of marker at index `i` (capped by next marker's start or `songDuration`). */
export function effectiveMarkerEnd<T extends SpanMarker>(
  markers: readonly T[],
  index: number,
  songDuration: number
): number {
  const m = markers[index];
  const nextStart = index + 1 < markers.length ? markers[index + 1].start : songDuration;
  if (m.end === null) return Math.max(m.start, nextStart);
  return Math.max(m.start, Math.min(m.end, nextStart));
}

/** Ensures markers are sorted by `start`, non-overlapping, and clamped to `[0, songDuration]`. */
export function normalizeMarkers<T extends SpanMarker>(
  markers: readonly T[],
  songDuration: number
): T[] {
  const sorted = [...markers]
    .map((m) => ({
      ...m,
      start: Math.max(0, Math.min(songDuration, m.start)),
      end: m.end === null ? null : Math.max(0, Math.min(songDuration, m.end)),
    }))
    .sort((a, b) => a.start - b.start);

  const out: T[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = { ...sorted[i] };
    const next = sorted[i + 1];
    if (cur.end !== null) {
      if (next && cur.end > next.start) {
        cur.end = next.start;
      }
      if (cur.end <= cur.start + 1e-4) {
        cur.end = next ? next.start : null;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Computes the end time for a new marker created at `start` so it stretches as far as possible:
 * until the next existing marker's start (strictly after `start`) or `songDuration` if none follows.
 */
export function stretchedMarkerEnd<T extends SpanMarker>(
  markers: readonly T[],
  start: number,
  songDuration: number
): number {
  let nextStart = songDuration;
  for (const m of markers) {
    if (m.start > start + 1e-4 && m.start < nextStart) {
      nextStart = m.start;
    }
  }
  return Math.max(Math.min(songDuration, start + MIN_MARKER_DURATION), nextStart);
}

/**
 * Computes horizontal auto-scroll delta (in px) for a frame of duration `dtSec`
 * when dragging a marker edge near or outside the left/right edges of the timeline viewport.
 */
export function computeEdgeAutoScrollPx(
  clientX: number,
  viewportLeft: number,
  viewportRight: number,
  dtSec: number,
  edgeZonePx = 36
): number {
  if (dtSec <= 0 || viewportRight <= viewportLeft) return 0;
  const clampedDt = Math.min(0.05, dtSec);
  const rightThreshold = viewportRight - edgeZonePx;
  const leftThreshold = viewportLeft + edgeZonePx;
  let dir = 0;
  let overshoot = 0;
  if (clientX > rightThreshold) {
    dir = 1;
    overshoot = clientX - rightThreshold;
  } else if (clientX < leftThreshold) {
    dir = -1;
    overshoot = leftThreshold - clientX;
  } else {
    return 0;
  }
  const ratio = Math.min(4.5, overshoot / Math.max(1, edgeZonePx));
  const speedPxPerSec = 60 + ratio * 240;
  return dir * speedPxPerSec * clampedDt;
}

/**
 * Computes the target `scrollLeft` to keep the playhead in view for the given follow mode.
 * Returns `null` if no scroll adjustment is needed.
 */
export function computePlayheadScrollTarget(
  playheadPx: number,
  scrollLeft: number,
  viewportWidth: number,
  scrollWidth: number,
  mode: 'page' | 'continuous' | 'off'
): number | null {
  if (mode === 'off' || viewportWidth <= 0) return null;
  const maxScroll = Math.max(0, scrollWidth - viewportWidth);
  let target: number | null = null;
  if (mode === 'continuous') {
    target = Math.max(0, Math.min(maxScroll, playheadPx - viewportWidth * 0.5));
  } else if (mode === 'page') {
    if (playheadPx > scrollLeft + viewportWidth * 0.9 || playheadPx < scrollLeft) {
      target = Math.max(0, Math.min(maxScroll, playheadPx - viewportWidth * 0.12));
    }
  }
  if (target === null || Math.abs(target - scrollLeft) < 1) return null;
  return target;
}

/**
 * Inserts a new marker with Logic Pro-style overwrite semantics:
 * - Never allows overlaps.
 * - Cuts any earlier marker at `marker.start`.
 * - Removes any existing marker completely covered by `[marker.start, newEnd]`.
 * - Trims any marker that starts inside `[marker.start, newEnd)` and extends past `newEnd` so it starts at `newEnd`.
 * - If an existing marker completely spans `[marker.start, newEnd]`, cuts it at `marker.start` (matching Logic Pro).
 */
export function insertMarker<T extends SpanMarker>(
  markers: readonly T[],
  marker: T,
  songDuration: number
): T[] {
  if (songDuration < MIN_MARKER_DURATION) return [...markers];
  const newStart = Math.max(0, Math.min(songDuration - MIN_MARKER_DURATION, marker.start));
  const newEnd =
    marker.end === null
      ? songDuration
      : Math.max(newStart + MIN_MARKER_DURATION, Math.min(songDuration, marker.end));

  const kept: T[] = [];
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const mEnd = effectiveMarkerEnd(markers, i, songDuration);

    // Completely before new marker
    if (mEnd <= newStart + 1e-4) {
      kept.push(m);
      continue;
    }
    // Completely after new marker
    if (m.start >= newEnd - 1e-4) {
      kept.push(m);
      continue;
    }
    // Starts before newStart -> cut where the new marker starts
    if (m.start < newStart - 1e-4) {
      kept.push({ ...m, end: newStart });
      continue;
    }
    // Starts inside [newStart, newEnd) and extends past newEnd -> trim its start to newEnd
    if (mEnd > newEnd + MIN_MARKER_DURATION) {
      kept.push({ ...m, start: newEnd, end: m.end });
    }
    // Otherwise completely covered by [newStart, newEnd] -> dropped
  }

  const clampedNew: T = {
    ...marker,
    start: newStart,
    end: marker.end === null ? null : newEnd,
  };
  return normalizeMarkers([...kept, clampedNew], songDuration);
}

/** Deletes a marker by id, leaving a gap (never auto-expanding the previous marker). */
export function deleteMarkerLeavingGap<T extends SpanMarker>(
  markers: readonly T[],
  id: string
): T[] {
  return deleteMarkersLeavingGaps(markers, new Set([id]));
}

/** Deletes multiple markers by id, leaving gaps where they were. */
export function deleteMarkersLeavingGaps<T extends SpanMarker>(
  markers: readonly T[],
  ids: ReadonlySet<string>
): T[] {
  if (ids.size === 0) return [...markers];
  const out: T[] = [];
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    if (ids.has(m.id)) {
      if (out.length > 0 && out[out.length - 1].end === null) {
        out[out.length - 1] = { ...out[out.length - 1], end: m.start };
      }
      continue;
    }
    out.push(m);
  }
  return out;
}

/**
 * Moves a marker's start or end edge.
 * If `moveSharedNeighbor` is true (default drag on a shared edge), the adjacent touching marker moves too.
 * Hold Cmd/Meta (`moveSharedNeighbor = false`) to move only the dragged marker's edge.
 */
export function resizeMarkerEdge<T extends SpanMarker>(
  markers: readonly T[],
  id: string,
  edge: 'start' | 'end',
  newTime: number,
  songDuration: number,
  moveSharedNeighbor = true
): T[] {
  const idx = markers.findIndex((m) => m.id === id);
  if (idx === -1) return [...markers];

  const copy = markers.map((m) => ({ ...m }));
  const cur = copy[idx];
  const prev = idx > 0 ? copy[idx - 1] : null;
  const next = idx + 1 < copy.length ? copy[idx + 1] : null;
  const clamped = Math.max(0, Math.min(songDuration, newTime));

  if (edge === 'start') {
    const curEnd = effectiveMarkerEnd(copy, idx, songDuration);
    const minT = prev ? prev.start + MIN_MARKER_DURATION : 0;
    const maxT = curEnd - MIN_MARKER_DURATION;
    const t = Math.max(minT, Math.min(maxT, clamped));

    const prevEnd = prev ? effectiveMarkerEnd(copy, idx - 1, songDuration) : -1;
    const isShared = prev !== null && Math.abs(prevEnd - cur.start) < 0.02;

    if (isShared && prev) {
      if (moveSharedNeighbor) {
        prev.end = t;
      } else if (t < prevEnd) {
        prev.end = t;
      } else if (prev.end === null) {
        prev.end = cur.start; // preserve gap when pulling start forward with Cmd
      }
    }
    cur.start = t;
  } else {
    const maxT = next
      ? moveSharedNeighbor
        ? effectiveMarkerEnd(copy, idx + 1, songDuration) - MIN_MARKER_DURATION
        : next.start
      : songDuration;
    const minT = cur.start + MIN_MARKER_DURATION;
    const t = Math.max(minT, Math.min(maxT, clamped));

    const curEnd = effectiveMarkerEnd(copy, idx, songDuration);
    const isShared = next !== null && Math.abs(curEnd - next.start) < 0.02;

    cur.end = t;
    if (isShared && next && moveSharedNeighbor) {
      next.start = t;
    }
  }

  return normalizeMarkers(copy, songDuration);
}

/** Splices newly detected chord markers into a region `[region.start, region.end]`, preserving markers outside. */
export function spliceChordsInRegion(
  existing: readonly ChordMarker[],
  incoming: readonly ChordMarker[],
  region: SelectionRegion,
  songDuration: number
): ChordMarker[] {
  const kept: ChordMarker[] = [];
  for (let i = 0; i < existing.length; i++) {
    const m = existing[i];
    const mEnd = effectiveMarkerEnd(existing, i, songDuration);
    if (mEnd <= region.start + 1e-4 || m.start >= region.end - 1e-4) {
      kept.push(m);
    } else {
      // Trim left portion before region
      if (m.start < region.start - 1e-4) {
        kept.push({ ...m, end: region.start });
      }
      // Trim right portion after region
      if (mEnd > region.end + 1e-4) {
        kept.push({ ...m, id: `${m.id}-tail`, start: region.end, end: m.end });
      }
    }
  }

  const clippedIncoming = incoming
    .map((m) => ({
      ...m,
      start: Math.max(region.start, m.start),
      end: m.end === null ? region.end : Math.min(region.end, m.end),
    }))
    .filter((m) => (m.end ?? region.end) > m.start + 1e-4);

  return normalizeMarkers([...kept, ...clippedIncoming], songDuration);
}

/** Snaps a time to the nearest beat in `grid` if within `thresholdSec`, otherwise returns `time`. */
export function snapTimeToGrid(time: number, grid: BarGrid | null, thresholdSec = 0.08): number {
  if (!grid || grid.beats.length === 0) return time;
  let best = time;
  let bestDist = thresholdSec;
  for (const b of grid.beats) {
    const d = Math.abs(b.time - time);
    if (d < bestDist) {
      bestDist = d;
      best = b.time;
    }
  }
  return best;
}

/** Returns active loop bounds only when Loop is enabled and valid. */
export function activeLoopBounds(
  loopEnabled: boolean,
  region: SelectionRegion | null
): SelectionRegion | null {
  if (!loopEnabled || !region) return null;
  if (region.end - region.start < 0.05) return null;
  return region;
}

/**
 * Esc clears selected marker(s) first; if none selected, clears the region (leaving loop off).
 */
export function escapeStep(state: {
  selectedChordIds: ReadonlySet<string>;
  selectedSectionIds: ReadonlySet<string>;
  region: SelectionRegion | null;
}): {
  selectedChordIds: Set<string>;
  selectedSectionIds: Set<string>;
  region: SelectionRegion | null;
  disableLoop: boolean;
} {
  if (state.selectedChordIds.size > 0 || state.selectedSectionIds.size > 0) {
    return {
      selectedChordIds: new Set(),
      selectedSectionIds: new Set(),
      region: state.region,
      disableLoop: false,
    };
  }
  return {
    selectedChordIds: new Set(),
    selectedSectionIds: new Set(),
    region: null,
    disableLoop: true,
  };
}

/** Creates a SectionMarker spanning the given chord markers or region. */
export function makeSectionFromSpan(
  start: number,
  end: number,
  name: string,
  color: string
): SectionMarker {
  return {
    id: crypto.randomUUID(),
    start,
    end,
    name,
    color,
  };
}

export type RegionHit = 'start' | 'end' | 'interior' | null;

/** Hit-tests `time` against the current selection region. */
export function hitTestRegion(
  time: number,
  region: SelectionRegion | null,
  pxPerSec: number,
  grabPx = 7
): RegionHit {
  if (!region || region.end - region.start < 0.02) return null;
  const grabSec = grabPx / Math.max(1, pxPerSec);
  if (Math.abs(time - region.start) <= grabSec) return 'start';
  if (Math.abs(time - region.end) <= grabSec) return 'end';
  if (time > region.start && time < region.end) return 'interior';
  return null;
}

/** Resizes a region edge to `newTime`, optionally snapping to the bar grid. */
export function resizeRegion(
  region: SelectionRegion,
  edge: 'start' | 'end',
  newTime: number,
  duration: number,
  grid: BarGrid | null,
  free = false
): SelectionRegion {
  const clamped = Math.max(0, Math.min(duration, newTime));
  const t = free ? clamped : snapTimeToGrid(clamped, grid, 0.12);
  if (edge === 'start') {
    const start = Math.min(t, region.end - 0.05);
    return { start: Math.max(0, start), end: region.end };
  }
  const end = Math.max(t, region.start + 0.05);
  return { start: region.start, end: Math.min(duration, end) };
}

/** Moves a region by `deltaSec`, clamping cleanly to `[0, duration]` and optionally snapping start to grid. */
export function moveRegion(
  initial: SelectionRegion,
  deltaSec: number,
  duration: number,
  grid: BarGrid | null,
  free = false
): SelectionRegion {
  const span = initial.end - initial.start;
  let nextStart = Math.max(0, Math.min(duration - span, initial.start + deltaSec));
  if (!free && grid) {
    const snapped = snapTimeToGrid(nextStart, grid, 0.12);
    if (snapped >= 0 && snapped + span <= duration + 1e-4) {
      nextStart = snapped;
    }
  }
  return { start: nextStart, end: Math.min(duration, nextStart + span) };
}

/** Moves a marker horizontally by `deltaSec`, overwriting overlapped spans without creating overlaps. */
export function moveMarker<T extends SpanMarker>(
  markers: readonly T[],
  id: string,
  deltaSec: number,
  songDuration: number,
  grid: BarGrid | null = null,
  free = false
): T[] {
  const idx = markers.findIndex((m) => m.id === id);
  if (idx === -1) return [...markers];

  const orig = markers[idx];
  const origEnd = effectiveMarkerEnd(markers, idx, songDuration);
  const span = Math.max(MIN_MARKER_DURATION, origEnd - orig.start);

  let nextStart = Math.max(0, Math.min(songDuration - span, orig.start + deltaSec));
  if (!free && grid) {
    const snapped = snapTimeToGrid(nextStart, grid, 0.08);
    if (snapped >= 0 && snapped + span <= songDuration + 1e-4) {
      nextStart = snapped;
    }
  }
  const nextEnd = Math.min(songDuration, nextStart + span);

  const others = deleteMarkerLeavingGap(markers, id);
  const moved: T = { ...orig, start: nextStart, end: nextEnd };
  return insertMarker(others, moved, songDuration);
}

/** Merges selected markers into a single span `[minStart, maxEnd]` keeping the earliest marker's data. */
export function mergeMarkers<T extends SpanMarker>(
  markers: readonly T[],
  ids: ReadonlySet<string>,
  songDuration: number
): T[] {
  if (ids.size < 2) return [...markers];
  let first: T | null = null;
  let minStart = Infinity;
  let maxEnd = 0;

  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    if (!ids.has(m.id)) continue;
    const end = effectiveMarkerEnd(markers, i, songDuration);
    if (m.start < minStart) {
      minStart = m.start;
      first = m;
    }
    if (end > maxEnd) maxEnd = end;
  }

  if (!first || !Number.isFinite(minStart) || maxEnd <= minStart) return [...markers];

  const remaining = deleteMarkersLeavingGaps(markers, ids);
  const merged: T = { ...first, start: minStart, end: maxEnd };
  return insertMarker(remaining, merged, songDuration);
}

/**
 * Merges newly detected chords with existing `userEdited` chords so manual edits are preserved.
 * Detected chords fill gaps around user-edited chords without overwriting them.
 */
export function mergeDetectedWithUserEdits(
  existing: readonly ChordMarker[],
  detected: readonly ChordMarker[],
  songDuration: number
): ChordMarker[] {
  const keptEdits: { marker: ChordMarker; end: number }[] = [];
  for (let i = 0; i < existing.length; i++) {
    const m = existing[i];
    if (m.userEdited) {
      keptEdits.push({ marker: m, end: effectiveMarkerEnd(existing, i, songDuration) });
    }
  }
  if (keptEdits.length === 0) {
    return normalizeMarkers(detected, songDuration);
  }

  let result = normalizeMarkers(detected, songDuration);
  for (const { marker, end } of keptEdits) {
    result = insertMarker(result, { ...marker, end }, songDuration);
  }
  return result;
}
