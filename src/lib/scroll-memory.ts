// The browser restores a scroll position as soon as the address changes. Lists can still be shorter
// than that then, so it would end up too high. This waits until the page is tall enough.

const SAVE_DELAY = 150;
const GIVE_UP_AFTER = 5000;

let saveTimer = 0;
let stopRestoring: (() => void) | null = null;

/** Remembers the position in the current history entry. Call this before leaving a page. */
export function savePosition(): void {
  window.clearTimeout(saveTimer);
  if (!stopRestoring) window.history.replaceState({ ...window.history.state, scrollY: window.scrollY }, '');
}

/** Browsers limit how often a history entry may change, so this doesn't save every step. */
function saveSoon(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(savePosition, SAVE_DELAY);
}

function restore(position: number): void {
  stopRestoring?.();
  const controller = new AbortController();
  const attempt = () => {
    window.scrollTo(0, position);
    // Positions can be fractions of a pixel.
    if (window.scrollY >= position - 1) stop();
  };
  const observer = new ResizeObserver(attempt);
  const timer = window.setTimeout(() => stop(), GIVE_UP_AFTER);
  function stop() {
    observer.disconnect();
    controller.abort();
    window.clearTimeout(timer);
    stopRestoring = null;
  }
  stopRestoring = stop;
  // Never move the page away from someone who has started to use it.
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, stop, { signal: controller.signal, passive: true });
  }
  observer.observe(document.body);
}

const savedPosition = (state: unknown): number | undefined =>
  (state as { scrollY?: number } | null)?.scrollY;

export function rememberScrollPositions(): void {
  window.history.scrollRestoration = 'manual';
  const initial = savedPosition(window.history.state);
  if (initial) restore(initial);
  window.addEventListener('scroll', saveSoon, { passive: true });
  window.addEventListener('popstate', ({ state }) => {
    stopRestoring?.();
    // Only pages that were open before have a position.
    const position = savedPosition(state);
    if (position !== undefined) restore(position);
    saveSoon();
  });
}
