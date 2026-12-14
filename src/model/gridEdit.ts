import { BarGrid, BeatPoint } from './types';

export function formatMeter(beatsPerBar: number): string {
  return beatsPerBar === 6 ? '6/8' : `${beatsPerBar}/4`;
}

function recomputeMedianBpm(beats: readonly BeatPoint[], fallbackBpm: number): number {
  const ibis: number[] = [];
  for (let i = 1; i < beats.length; i++) {
    const d = beats[i].time - beats[i - 1].time;
    if (d > 0.15 && d < 2.5) ibis.push(d);
  }
  if (ibis.length === 0) return fallbackBpm;
  ibis.sort((a, b) => a - b);
  return Math.max(30, Math.min(300, 60 / ibis[Math.floor(ibis.length / 2)]));
}

/** Re-assigns barIndex and beatInBar for `beats` given the index of bar 1 beat 1. */
function reindexBeatsFromAnchor(
  beats: readonly BeatPoint[],
  anchorIdx: number,
  beatsPerBar: number
): BeatPoint[] {
  const safeMeter = Math.max(2, Math.min(12, Math.round(beatsPerBar)));
  return beats.map((b, i) => {
    const rel = i - anchorIdx;
    if (rel < 0) {
      const beatInBar = (((rel % safeMeter) + safeMeter) % safeMeter) + 1;
      const barIndex = Math.floor(rel / safeMeter) + 1; // 0, -1, ...
      return { ...b, beatInBar, barIndex };
    }
    return {
      ...b,
      beatInBar: (rel % safeMeter) + 1,
      barIndex: Math.floor(rel / safeMeter) + 1,
    };
  });
}

/** Builds a uniform bar grid at `bpm` and `beatsPerBar`, anchored at `anchorTime` (bar 1 beat 1). */
export function buildUniformBarGrid(
  bpm: number,
  beatsPerBar: number,
  duration: number,
  anchorTime = 0
): BarGrid {
  const safeBpm = Math.max(30, Math.min(300, bpm));
  const safeMeter = Math.max(2, Math.min(12, Math.round(beatsPerBar)));
  const beatDur = 60 / safeBpm;

  let startBeatOffset = 0;
  while (anchorTime + (startBeatOffset - 1) * beatDur >= 0) {
    startBeatOffset -= 1;
  }

  const raw: BeatPoint[] = [];
  let anchorIdx = 0;
  for (let idx = startBeatOffset; ; idx++) {
    const t = anchorTime + idx * beatDur;
    if (t > duration + 1e-4) break;
    if (t < -1e-4) continue;
    if (idx === 0) anchorIdx = raw.length;
    raw.push({ time: t, beatInBar: 1, barIndex: 1 });
  }

  return {
    bpm: safeBpm,
    beatsPerBar: safeMeter,
    beats: reindexBeatsFromAnchor(raw, anchorIdx, safeMeter),
  };
}

/** Re-bars an existing grid with a new `beatsPerBar`, keeping all beat timestamps intact. */
export function changeGridMeter(grid: BarGrid, beatsPerBar: number): BarGrid {
  const safeMeter = Math.max(2, Math.min(12, Math.round(beatsPerBar)));
  const firstBar1 = grid.beats.findIndex((b) => b.barIndex === 1 && b.beatInBar === 1);
  const anchorIdx = firstBar1 >= 0 ? firstBar1 : 0;

  return {
    ...grid,
    beatsPerBar: safeMeter,
    beats: reindexBeatsFromAnchor(grid.beats, anchorIdx, safeMeter),
  };
}

/**
 * Doubles or halves the tempo of an existing grid while preserving variable-tempo
 * beat timestamps (drops every other beat on 0.5x, inserts midpoints on 2x).
 */
export function scaleGridTempo(grid: BarGrid, factor: 0.5 | 2, duration: number): BarGrid {
  if (grid.beats.length < 2) {
    const anchor = grid.beats[0]?.time ?? 0;
    return buildUniformBarGrid(grid.bpm * factor, grid.beatsPerBar, duration, anchor);
  }

  const firstBar1 = grid.beats.findIndex((b) => b.barIndex === 1 && b.beatInBar === 1);
  const anchorOrigIdx = firstBar1 >= 0 ? firstBar1 : 0;

  if (factor === 0.5) {
    const parity = anchorOrigIdx % 2;
    const kept: BeatPoint[] = [];
    let newAnchorIdx = 0;
    for (let i = 0; i < grid.beats.length; i++) {
      if (i % 2 === parity) {
        if (i === anchorOrigIdx) newAnchorIdx = kept.length;
        kept.push({ ...grid.beats[i] });
      }
    }
    const reindexed = reindexBeatsFromAnchor(kept, newAnchorIdx, grid.beatsPerBar);
    return {
      bpm: recomputeMedianBpm(reindexed, Math.max(30, grid.bpm * 0.5)),
      beatsPerBar: grid.beatsPerBar,
      beats: reindexed,
    };
  }

  // factor === 2: insert midpoint beats between each consecutive pair
  const expanded: BeatPoint[] = [];
  let newAnchorIdx = 0;
  for (let i = 0; i < grid.beats.length; i++) {
    if (i === anchorOrigIdx) newAnchorIdx = expanded.length;
    expanded.push({ ...grid.beats[i] });
    if (i + 1 < grid.beats.length) {
      const mid = 0.5 * (grid.beats[i].time + grid.beats[i + 1].time);
      expanded.push({ time: mid, beatInBar: 1, barIndex: 1 });
    } else if (i > 0) {
      const lastStep = 0.5 * (grid.beats[i].time - grid.beats[i - 1].time);
      const nextT = grid.beats[i].time + lastStep;
      if (nextT <= duration + 1e-4) {
        expanded.push({ time: nextT, beatInBar: 1, barIndex: 1 });
      }
    }
  }
  const reindexed = reindexBeatsFromAnchor(expanded, newAnchorIdx, grid.beatsPerBar);
  return {
    bpm: recomputeMedianBpm(reindexed, Math.min(300, grid.bpm * 2)),
    beatsPerBar: grid.beatsPerBar,
    beats: reindexed,
  };
}

/** Sets Bar 1 Beat 1 to the beat nearest `time`, keeping all beat timestamps intact. */
export function setBarOneAtTime(grid: BarGrid, time: number): BarGrid {
  if (grid.beats.length === 0) return grid;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < grid.beats.length; i++) {
    const d = Math.abs(grid.beats[i].time - time);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const reindexed = reindexBeatsFromAnchor(grid.beats, bestIdx, grid.beatsPerBar);
  reindexed[bestIdx] = { ...reindexed[bestIdx], pinned: true };
  return { ...grid, beats: reindexed };
}

/**
 * Moves a downbeat (bar line) at `beatIdx` to `newTime`.
 * - If `shiftSubsequent` is true (Option/Alt-drag), shifts `beatIdx` and every later beat by `delta`.
 * - Otherwise, moves `beatIdx` and proportionally re-interpolates internal beats of the adjacent bars.
 */
export function moveBarLine(
  grid: BarGrid,
  beatIdx: number,
  newTime: number,
  duration: number,
  shiftSubsequent: boolean
): BarGrid {
  if (beatIdx < 0 || beatIdx >= grid.beats.length) return grid;
  const beats = grid.beats.map((b) => ({ ...b }));
  const oldTime = beats[beatIdx].time;
  const MIN_STEP = 0.05;

  if (shiftSubsequent) {
    const minTime = beatIdx > 0 ? beats[beatIdx - 1].time + MIN_STEP : 0;
    const clamped = Math.max(minTime, Math.min(duration, newTime));
    const delta = clamped - oldTime;
    for (let i = beatIdx; i < beats.length; i++) {
      beats[i].time = Math.max(0, Math.min(duration, beats[i].time + delta));
    }
    beats[beatIdx].pinned = true;
    return { ...grid, bpm: recomputeMedianBpm(beats, grid.bpm), beats };
  }

  // Find previous and next bar downbeats (or grid ends)
  let prevDbIdx = -1;
  for (let i = beatIdx - 1; i >= 0; i--) {
    if (beats[i].beatInBar === 1) {
      prevDbIdx = i;
      break;
    }
  }
  let nextDbIdx = -1;
  for (let i = beatIdx + 1; i < beats.length; i++) {
    if (beats[i].beatInBar === 1) {
      nextDbIdx = i;
      break;
    }
  }

  const minTime = prevDbIdx >= 0 ? beats[prevDbIdx].time + MIN_STEP * (beatIdx - prevDbIdx) : 0;
  const maxTime =
    nextDbIdx >= 0 ? beats[nextDbIdx].time - MIN_STEP * (nextDbIdx - beatIdx) : duration;
  const clamped = Math.max(minTime, Math.min(maxTime, newTime));

  beats[beatIdx].time = clamped;
  beats[beatIdx].pinned = true;

  // Interpolate beats between prevDbIdx and beatIdx
  if (prevDbIdx >= 0 && beatIdx - prevDbIdx > 1) {
    const span = clamped - beats[prevDbIdx].time;
    const count = beatIdx - prevDbIdx;
    for (let k = 1; k < count; k++) {
      beats[prevDbIdx + k].time = beats[prevDbIdx].time + (span * k) / count;
    }
  } else if (prevDbIdx < 0 && beatIdx > 0) {
    const delta = clamped - oldTime;
    for (let i = 0; i < beatIdx; i++) {
      beats[i].time = Math.max(0, beats[i].time + delta);
    }
  }

  // Interpolate beats between beatIdx and nextDbIdx
  if (nextDbIdx >= 0 && nextDbIdx - beatIdx > 1) {
    const span = beats[nextDbIdx].time - clamped;
    const count = nextDbIdx - beatIdx;
    for (let k = 1; k < count; k++) {
      beats[beatIdx + k].time = clamped + (span * k) / count;
    }
  } else if (nextDbIdx < 0 && beatIdx < beats.length - 1) {
    const delta = clamped - oldTime;
    for (let i = beatIdx + 1; i < beats.length; i++) {
      beats[i].time = Math.min(duration, beats[i].time + delta);
    }
  }

  return { ...grid, bpm: recomputeMedianBpm(beats, grid.bpm), beats };
}
