import { useEffect, useState } from 'react';
import type { TimedPlayerState } from '../../api/types';

/** Seconds played at the given time. The server only reports changes, not every second. */
export function elapsedAt(state: TimedPlayerState, now: number): number {
  const sinceUpdate = state.state === 'play' ? Math.max(0, now - state.receivedAt) / 1000 : 0;
  const elapsed = state.elapsedTime + sinceUpdate;
  return state.totalTime > 0 ? Math.min(elapsed, state.totalTime) : elapsed;
}

export function useElapsed(state: TimedPlayerState | undefined): number {
  const [now, setNow] = useState(Date.now);
  const playing = state?.state === 'play';
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [playing]);
  return state ? elapsedAt(state, now) : 0;
}
