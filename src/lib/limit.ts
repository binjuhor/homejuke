/** Runs at most `max` tasks at a time. The rest wait their turn. */
export function createLimit(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next task, so nobody can jump the queue.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
