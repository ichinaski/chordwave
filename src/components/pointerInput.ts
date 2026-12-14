import type React from 'react';

// Touch support for the drag gestures. Mouse and pen presses keep using mousedown/mousemove/mouseup
// exactly as before; only finger presses come in through pointer events. Browsers follow a tap with
// emulated mouse events, so a mousedown shortly after a finger press or lift is ignored.

const EMULATED_MOUSE_WINDOW_MS = 800;
let lastTouchPressAt = -Infinity;

const now = () => performance.now();

export function isTouchPress(e: React.MouseEvent | MouseEvent): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return typeof PointerEvent !== 'undefined' && native instanceof PointerEvent && native.pointerType === 'touch';
}

const markTouch = (e: PointerEvent) => {
  if (e.pointerType === 'touch') lastTouchPressAt = now();
};

/** Starts `handler` on a mouse or pen press (unchanged) or on a finger press. Spread onto the element. */
export function pressHandlers<E extends Element = Element>(handler: (e: React.MouseEvent<E>) => void) {
  return {
    onMouseDown: (e: React.MouseEvent<E>) => {
      if (now() - lastTouchPressAt < EMULATED_MOUSE_WINDOW_MS) return;
      handler(e);
    },
    onPointerDown: (e: React.PointerEvent<E>) => {
      if (e.pointerType !== 'touch' || !e.isPrimary) return;
      lastTouchPressAt = now();
      handler(e);
    },
  };
}

/**
 * Follows the drag that `down` started until the button or finger lifts. `cancelled` is true when the
 * browser took a touch over (for example to scroll) or a long-press opened a context menu. Returns a
 * function that stops listening.
 */
export function trackDrag(
  down: React.MouseEvent | MouseEvent,
  onMove: (ev: MouseEvent) => void,
  onEnd?: (ev: MouseEvent, cancelled: boolean) => void
): () => void {
  const native = 'nativeEvent' in down ? down.nativeEvent : down;
  if (isTouchPress(native)) {
    const id = (native as PointerEvent).pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === id) onMove(ev);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      cleanup();
      onEnd?.(ev, ev.type === 'pointercancel');
    };
    // A menu opened under the finger ends the drag, so a later move doesn't drag behind the menu
    const menu = (ev: MouseEvent) => {
      if (!ev.defaultPrevented) return;
      cleanup();
      onEnd?.(ev, true);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('contextmenu', menu);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('contextmenu', menu);
    return cleanup;
  }

  const up = (ev: MouseEvent) => {
    cleanup();
    onEnd?.(ev, false);
  };
  const cleanup = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', up);
  return cleanup;
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;

let cancelLongPress: () => void = () => {};
let swallowClickUntil = -Infinity;
// Set while a gesture owns the current hold; the browser's own long-press menu (Android) is dropped then
let holdClaimed = false;

/** Stops a pending long-press menu, for a gesture that gives the hold its own meaning. */
export function cancelPendingLongPress(): void {
  cancelLongPress();
  holdClaimed = true;
}

/**
 * Opens the context menu for a touch at (x, y) on `target`, the way a long-press does. Returns whether
 * a menu handled it; if so, the click that follows the lift is swallowed.
 */
export function openTouchContextMenu(target: Element, x: number, y: number): boolean {
  if (!target.isConnected) return false;
  const handled = !target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window })
  );
  if (handled) swallowClickUntil = now() + 1000;
  return handled;
}

/**
 * Turns a finger long-press into a `contextmenu` event on the pressed element, so the right-click menus
 * work on iOS (Android already fires one natively; whichever comes first wins). When a menu opens, the
 * click that follows the lift is swallowed so it doesn't close the menu or select what was under it.
 */
export function installTouchContextMenu(): () => void {
  let timer: number | null = null;
  let pressId = -1;
  let startX = 0;
  let startY = 0;
  let target: EventTarget | null = null;
  let firedAt = -Infinity;

  const clearTimer = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  cancelLongPress = clearTimer;

  const onDown = (e: PointerEvent) => {
    swallowClickUntil = -Infinity;
    holdClaimed = false;
    clearTimer();
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    pressId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    target = e.target;
    timer = window.setTimeout(() => {
      timer = null;
      if (!(target instanceof Element)) return;
      if (openTouchContextMenu(target, startX, startY)) firedAt = now();
    }, LONG_PRESS_MS);
  };

  const onMove = (e: PointerEvent) => {
    if (timer === null || e.pointerId !== pressId) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > LONG_PRESS_SLOP_PX) clearTimer();
  };

  const onEnd = (e: PointerEvent) => {
    // iOS sends the emulated mouse events after the lift, so time the filter from here too
    markTouch(e);
    if (e.pointerId === pressId) {
      clearTimer();
      holdClaimed = false;
    }
  };

  const onNativeMenu = (e: MouseEvent) => {
    if (!e.isTrusted) return;
    if (holdClaimed || now() - firedAt < 1500) {
      // Our long-press already opened the menu; drop the browser's own.
      e.preventDefault();
      e.stopPropagation();
    } else {
      clearTimer();
    }
  };

  const onClick = (e: MouseEvent) => {
    if (now() > swallowClickUntil) return;
    swallowClickUntil = -Infinity;
    e.preventDefault();
    e.stopPropagation();
  };

  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onEnd, true);
  window.addEventListener('pointercancel', onEnd, true);
  window.addEventListener('scroll', clearTimer, true);
  window.addEventListener('contextmenu', onNativeMenu, true);
  window.addEventListener('click', onClick, true);
  return () => {
    clearTimer();
    cancelLongPress = () => {};
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onEnd, true);
    window.removeEventListener('pointercancel', onEnd, true);
    window.removeEventListener('scroll', clearTimer, true);
    window.removeEventListener('contextmenu', onNativeMenu, true);
    window.removeEventListener('click', onClick, true);
  };
}
