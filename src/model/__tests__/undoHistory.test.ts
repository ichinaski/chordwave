import { describe, expect, it } from 'vitest';
import { canRedo, canUndo, createUndoStack, pushUndoState, redoState, undoState } from '../undoHistory';

describe('undoHistory', () => {
  it('supports push, undo, redo, and clears future on new push', () => {
    let s = createUndoStack(0);
    expect(canUndo(s)).toBe(false);
    s = pushUndoState(s, 1);
    s = pushUndoState(s, 2);
    expect(s.present).toBe(2);
    s = undoState(s);
    expect(s.present).toBe(1);
    expect(canRedo(s)).toBe(true);
    s = redoState(s);
    expect(s.present).toBe(2);
    s = undoState(s);
    s = pushUndoState(s, 99);
    expect(canRedo(s)).toBe(false);
    expect(s.present).toBe(99);
  });
});
