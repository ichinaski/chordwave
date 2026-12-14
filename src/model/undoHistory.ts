export interface UndoStack<T> {
  past: T[];
  present: T;
  future: T[];
}

const MAX_HISTORY = 100;

export function createUndoStack<T>(initial: T): UndoStack<T> {
  return { past: [], present: initial, future: [] };
}

export function pushUndoState<T>(stack: UndoStack<T>, next: T): UndoStack<T> {
  const past = [...stack.past, stack.present];
  if (past.length > MAX_HISTORY) {
    past.shift();
  }
  return { past, present: next, future: [] };
}

export function undoState<T>(stack: UndoStack<T>): UndoStack<T> {
  if (stack.past.length === 0) return stack;
  const previous = stack.past[stack.past.length - 1];
  return {
    past: stack.past.slice(0, -1),
    present: previous,
    future: [stack.present, ...stack.future],
  };
}

export function redoState<T>(stack: UndoStack<T>): UndoStack<T> {
  if (stack.future.length === 0) return stack;
  const next = stack.future[0];
  return {
    past: [...stack.past, stack.present],
    present: next,
    future: stack.future.slice(1),
  };
}

export function canUndo<T>(stack: UndoStack<T>): boolean {
  return stack.past.length > 0;
}

export function canRedo<T>(stack: UndoStack<T>): boolean {
  return stack.future.length > 0;
}
