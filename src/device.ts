/**
 * A phone: touch is the main input and the screen's short side is phone-sized (under 600 CSS px).
 * Tablets and desktops are not phones. Phones get less memory per tab than the ML models need,
 * so heavy work is opt-in there and the ML workers are closed after each job.
 */
export const IS_PHONE =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches &&
  Math.min(window.screen.width, window.screen.height) < 600;

export const PHONE_MEMORY_WARNING =
  'This needs more memory than most phones give a web page, so it may not finish here. If the page reloads, ' +
  'run it on a computer and open the project on your phone.';
