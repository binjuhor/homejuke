/** Tabs often show no more than this. */
const FITS = 20;
const GAP = ' · ';
const STEP_MS = 400;
/** The start stays longer, so that it can be read. */
const REST_MS = 3000;

/** The title as it looks after some steps. It starts again from the front once it has passed. */
export function titleAt(title: string, step: number): string {
  // By whole characters, so that emoji stay in one piece.
  const characters = [...(title + GAP).normalize('NFC')];
  const start = step % characters.length;
  return [...characters.slice(start), ...characters.slice(0, start)].join('').trim();
}

/** Shows a title in the browser tab, and moves it along if it is long. Returns how to stop that. */
export function scrollTitle(title: string, moves: boolean): () => void {
  document.title = title;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!moves || still || [...title].length <= FITS) return () => {};
  const length = [...(title + GAP).normalize('NFC')].length;
  let step = 0;
  let timer = setTimeout(next, REST_MS);
  function next(): void {
    step = (step + 1) % length;
    document.title = step === 0 ? title : titleAt(title, step);
    timer = setTimeout(next, step === 0 ? REST_MS : STEP_MS);
  }
  return () => clearTimeout(timer);
}
