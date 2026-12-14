import { describe, expect, it } from 'vitest';
import {
  activeLoopBounds,
  computeEdgeAutoScrollPx,
  computePlayheadScrollTarget,
  deleteMarkerLeavingGap,
  escapeStep,
  hitTestRegion,
  insertMarker,
  mergeDetectedWithUserEdits,
  mergeMarkers,
  moveMarker,
  moveRegion,
  resizeMarkerEdge,
  resizeRegion,
  spliceChordsInRegion,
  stretchedMarkerEnd,
} from '../timelineRules';
import { buildUniformBarGrid, changeGridMeter, scaleGridTempo } from '../gridEdit';
import { ChordMarker } from '../types';
import { parseChord } from '../chord';

function mk(id: string, start: number, end: number | null, name = 'C'): ChordMarker {
  return { id, start, end, chord: parseChord(name)! };
}

describe('timelineRules', () => {
  it('inserts markers with Logic Pro overwrite semantics (no overlaps)', () => {
    const existing = [mk('1', 0, 4, 'C'), mk('2', 4, 7, 'G'), mk('3', 7, 10, 'Am')];
    // Insert a marker spanning [2, 8]: cuts '1' at 2, removes '2', trims '3' to start at 8
    const res = insertMarker(existing, mk('new', 2, 8, 'F'), 10);
    expect(res.map((m) => [m.id, m.start, m.end])).toEqual([
      ['1', 0, 2],
      ['new', 2, 8],
      ['3', 8, 10],
    ]);
  });

  it('deletes a marker leaving a gap even when predecessor had null end', () => {
    const markers = [mk('1', 0, null, 'C'), mk('2', 4, 8, 'G'), mk('3', 8, null, 'Am')];
    const after = deleteMarkerLeavingGap(markers, '2');
    expect(after).toHaveLength(2);
    expect(after[0].end).toBe(4);
    expect(after[1].start).toBe(8);
  });

  it('moves shared neighbor edge when moveSharedNeighbor is true, and leaves gap when false', () => {
    const markers = [mk('1', 0, 4, 'C'), mk('2', 4, 8, 'G')];
    const shared = resizeMarkerEdge(markers, '2', 'start', 5, 10, true);
    expect(shared[0].end).toBe(5);
    expect(shared[1].start).toBe(5);

    const solo = resizeMarkerEdge(markers, '2', 'start', 5, 10, false);
    expect(solo[0].end).toBe(4);
    expect(solo[1].start).toBe(5);
  });

  it('splices chords only inside a selected region', () => {
    const existing = [mk('1', 0, 10, 'C')];
    const incoming = [mk('n1', 3, 6, 'F')];
    const spliced = spliceChordsInRegion(existing, incoming, { start: 3, end: 6 }, 10);
    expect(spliced.map((m) => [m.start, m.end, m.chord.root])).toEqual([
      [0, 3, 0],
      [3, 6, 5],
      [6, 10, 0],
    ]);
  });

  it('implements escapeStep and activeLoopBounds', () => {
    const step1 = escapeStep({
      selectedChordIds: new Set(['1']),
      selectedSectionIds: new Set(),
      region: { start: 2, end: 6 },
    });
    expect(step1.selectedChordIds.size).toBe(0);
    expect(step1.region).toEqual({ start: 2, end: 6 });
    expect(step1.disableLoop).toBe(false);

    const step2 = escapeStep({
      selectedChordIds: new Set(),
      selectedSectionIds: new Set(),
      region: { start: 2, end: 6 },
    });
    expect(step2.region).toBeNull();
    expect(step2.disableLoop).toBe(true);

    expect(activeLoopBounds(false, { start: 1, end: 4 })).toBeNull();
    expect(activeLoopBounds(true, { start: 1, end: 4 })).toEqual({ start: 1, end: 4 });
  });

  it('hit-tests, resizes, and moves selection regions', () => {
    const reg = { start: 4, end: 8 };
    expect(hitTestRegion(4.02, reg, 50)).toBe('start');
    expect(hitTestRegion(7.98, reg, 50)).toBe('end');
    expect(hitTestRegion(6.0, reg, 50)).toBe('interior');
    expect(hitTestRegion(1.0, reg, 50)).toBeNull();

    const resized = resizeRegion(reg, 'end', 10, 20, null, true);
    expect(resized).toEqual({ start: 4, end: 10 });

    const moved = moveRegion(reg, 2, 20, null, true);
    expect(moved).toEqual({ start: 6, end: 10 });
  });

  it('builds, scales, and re-meters bar grids cleanly', () => {
    const g = buildUniformBarGrid(120, 4, 8, 0);
    expect(g.bpm).toBe(120);
    expect(g.beatsPerBar).toBe(4);
    expect(g.beats[0]).toEqual({ time: 0, beatInBar: 1, barIndex: 1 });
    expect(g.beats[4]).toEqual({ time: 2, beatInBar: 1, barIndex: 2 });

    const waltz = changeGridMeter(g, 3);
    expect(waltz.beatsPerBar).toBe(3);
    expect(waltz.beats[3]).toEqual({ time: 1.5, beatInBar: 1, barIndex: 2 });

    const half = scaleGridTempo(g, 0.5, 8);
    expect(half.bpm).toBe(60);
  });

  it('moves markers horizontally, merges selected markers, and preserves user-edited chords', () => {
    const markers = [mk('1', 0, 2, 'C'), mk('2', 2, 4, 'G'), mk('3', 4, 6, 'Am')];
    const moved = moveMarker(markers, '1', 3, 10, null, true);
    expect(moved.find((m) => m.id === '1')).toMatchObject({ start: 3, end: 5 });

    const merged = mergeMarkers(markers, new Set(['1', '2']), 10);
    expect(merged.map((m) => [m.id, m.start, m.end])).toEqual([
      ['1', 0, 4],
      ['3', 4, 6],
    ]);

    const existing: ChordMarker[] = [
      { ...mk('e1', 0, 2, 'C'), userEdited: true },
      { ...mk('e2', 2, 6, 'G'), userEdited: false },
    ];
    const detected: ChordMarker[] = [mk('d1', 0, 4, 'F'), mk('d2', 4, 6, 'Am')];
    const kept = mergeDetectedWithUserEdits(existing, detected, 6);
    expect(kept.map((m) => [m.start, m.end, m.chord.root, Boolean(m.userEdited)])).toEqual([
      [0, 2, 0, true],
      [2, 4, 5, false],
      [4, 6, 9, false],
    ]);
  });

  it('stretches a new section to the end of the song or next section and closes any section it splits', () => {
    const duration = 120;

    // 1. Empty lane -> stretches to end of song
    const end1 = stretchedMarkerEnd([], 10, duration);
    expect(end1).toBe(120);
    const s1 = insertMarker([], mk('intro', 10, end1), duration);
    expect(s1.map((m) => [m.id, m.start, m.end])).toEqual([['intro', 10, 120]]);

    // 2. Insert in the middle of an existing section -> closes it and stretches to end of song
    const end2 = stretchedMarkerEnd(s1, 40, duration);
    expect(end2).toBe(120);
    const s2 = insertMarker(s1, mk('verse', 40, end2), duration);
    expect(s2.map((m) => [m.id, m.start, m.end])).toEqual([
      ['intro', 10, 40],
      ['verse', 40, 120],
    ]);

    // 3. Insert in the middle of the first section -> closes it and stops at the next section
    const end3 = stretchedMarkerEnd(s2, 25, duration);
    expect(end3).toBe(40);
    const s3 = insertMarker(s2, mk('pre', 25, end3), duration);
    expect(s3.map((m) => [m.id, m.start, m.end])).toEqual([
      ['intro', 10, 25],
      ['pre', 25, 40],
      ['verse', 40, 120],
    ]);

    // 4. Insert in a gap before the first section -> stretches up to the first section
    const end4 = stretchedMarkerEnd(s3, 0, duration);
    expect(end4).toBe(10);
    const s4 = insertMarker(s3, mk('pickup', 0, end4), duration);
    expect(s4.map((m) => [m.id, m.start, m.end])).toEqual([
      ['pickup', 0, 10],
      ['intro', 10, 25],
      ['pre', 25, 40],
      ['verse', 40, 120],
    ]);
  });

  it('computes horizontal auto-scroll deltas when resizing near or outside viewport edges', () => {
    // Inside safe middle -> 0
    expect(computeEdgeAutoScrollPx(500, 100, 900, 1 / 60)).toBe(0);

    // Near right edge and further past right edge -> positive and accelerating
    const nearRight = computeEdgeAutoScrollPx(882, 100, 900, 1 / 60);
    const pastRight = computeEdgeAutoScrollPx(960, 100, 900, 1 / 60);
    expect(nearRight).toBeGreaterThan(0);
    expect(pastRight).toBeGreaterThan(nearRight);

    // Near left edge and further past left edge -> negative and accelerating
    const nearLeft = computeEdgeAutoScrollPx(118, 100, 900, 1 / 60);
    const pastLeft = computeEdgeAutoScrollPx(40, 100, 900, 1 / 60);
    expect(nearLeft).toBeLessThan(0);
    expect(pastLeft).toBeLessThan(nearLeft);

    // Non-positive dt -> 0
    expect(computeEdgeAutoScrollPx(960, 100, 900, 0)).toBe(0);
  });

  it('computes playhead scroll targets for page, continuous, and off follow modes', () => {
    // Page mode: already visible -> null
    expect(computePlayheadScrollTarget(400, 200, 1000, 5000, 'page')).toBeNull();
    // Page mode: Home (0px) while scrolled right -> jumps back to 0
    expect(computePlayheadScrollTarget(0, 1200, 1000, 5000, 'page')).toBe(0);
    // Page mode: jumped ahead past right edge -> places playhead at 12% from left
    expect(computePlayheadScrollTarget(2500, 200, 1000, 5000, 'page')).toBe(2380);
    // Continuous mode: centers playhead clamped to [0, maxScroll]
    expect(computePlayheadScrollTarget(2500, 0, 1000, 5000, 'continuous')).toBe(2000);
    expect(computePlayheadScrollTarget(0, 1200, 1000, 5000, 'continuous')).toBe(0);
    // Off mode: never scrolls
    expect(computePlayheadScrollTarget(0, 1200, 1000, 5000, 'off')).toBeNull();
  });
});
