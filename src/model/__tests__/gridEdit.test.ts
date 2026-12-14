import { describe, expect, it } from 'vitest';
import {
  buildUniformBarGrid,
  moveBarLine,
  scaleGridTempo,
  setBarOneAtTime,
} from '../gridEdit';
import { BarGrid } from '../types';

describe('gridEdit', () => {
  it('preserves variable-tempo beat timestamps when halving and doubling tempo', () => {
    // Slightly rubato beat grid
    const rubato: BarGrid = {
      bpm: 120,
      beatsPerBar: 4,
      beats: [
        { time: 0.0, beatInBar: 1, barIndex: 1 },
        { time: 0.48, beatInBar: 2, barIndex: 1 },
        { time: 1.02, beatInBar: 3, barIndex: 1 },
        { time: 1.55, beatInBar: 4, barIndex: 1 },
        { time: 2.1, beatInBar: 1, barIndex: 2 },
      ],
    };

    const halved = scaleGridTempo(rubato, 0.5, 4);
    expect(halved.beats.map((b) => b.time)).toEqual([0.0, 1.02, 2.1]);

    const doubled = scaleGridTempo(rubato, 2, 4);
    expect(doubled.beats[0].time).toBeCloseTo(0.0, 5);
    expect(doubled.beats[1].time).toBeCloseTo(0.24, 5);
    expect(doubled.beats[2].time).toBeCloseTo(0.48, 5);
    expect(doubled.beats[4].time).toBeCloseTo(1.02, 5);
  });

  it('sets Bar 1 at playhead and marks earlier beats as pickup bars', () => {
    const g = buildUniformBarGrid(120, 4, 8, 0);
    // Beat index 2 is at t=1.0s
    const shifted = setBarOneAtTime(g, 1.02);
    expect(shifted.beats[2]).toMatchObject({ time: 1.0, barIndex: 1, beatInBar: 1, pinned: true });
    expect(shifted.beats[0].barIndex).toBe(0);
    expect(shifted.beats[1].barIndex).toBe(0);
    expect(shifted.beats[6]).toMatchObject({ time: 3.0, barIndex: 2, beatInBar: 1 });
  });

  it('moves a single bar line with neighbor interpolation and shifts subsequent bars when Option-dragged', () => {
    const g = buildUniformBarGrid(120, 4, 6, 0);
    // Downbeat of bar 2 is at beatIdx=4 (t=2.0s); move it to 2.4s without shifting bar 3 (t=4.0s)
    const local = moveBarLine(g, 4, 2.4, 6, false);
    expect(local.beats[4].time).toBeCloseTo(2.4, 5);
    expect(local.beats[4].pinned).toBe(true);
    expect(local.beats[2].time).toBeCloseTo(1.2, 5); // midpoint of [0, 2.4]
    expect(local.beats[8].time).toBeCloseTo(4.0, 5); // bar 3 unchanged
    expect(local.beats[6].time).toBeCloseTo(3.2, 5); // midpoint of [2.4, 4.0]

    // With shiftSubsequent=true, bar 3 shifts by +0.4s too
    const shifted = moveBarLine(g, 4, 2.4, 6, true);
    expect(shifted.beats[4].time).toBeCloseTo(2.4, 5);
    expect(shifted.beats[8].time).toBeCloseTo(4.4, 5);
  });
});
