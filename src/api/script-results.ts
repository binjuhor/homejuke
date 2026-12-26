type Listener = (succeeded: boolean) => void;

const listeners = new Set<Listener>();

export function announceScriptEnd(succeeded: boolean): void {
  listeners.forEach((listener) => listener(succeeded));
}

/**
 * myMPD tells every browser when any script ends, without saying which run it was.
 * With several scripts running at once, the first one to end is reported.
 */
export function onScriptEnd(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
