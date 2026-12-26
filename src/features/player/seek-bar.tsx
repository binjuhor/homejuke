import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { call } from '../../api/client';
import { playerStateQuery } from '../../api/queries';
import { t } from '../../i18n';
import { formatTime } from '../../lib/format-time';
import { useElapsed } from './progress';
import { Slider } from './slider';

export function SeekBar() {
  const client = useQueryClient();
  const { data: state } = useQuery(playerStateQuery);
  const elapsed = useElapsed(state);
  // Position chosen by the user, shown until the server confirms it.
  const [chosen, setChosen] = useState<number | null>(null);
  const seek = useMutation({
    mutationFn: (seconds: number) => call('PLAYER_SEEK_CURRENT', { seek: seconds, relative: false }),
    // Continue from here even if the live update gets lost.
    onSuccess: (_result, seconds) =>
      client.setQueryData(
        playerStateQuery.queryKey,
        (known) => known && { ...known, elapsedTime: seconds, receivedAt: Date.now() },
      ),
    onError: () => setChosen(null),
  });
  const [committed, setCommitted] = useState(false);
  useEffect(() => {
    if (!committed) return;
    setChosen(null);
    setCommitted(false);
    // Only a new server state should end the preview.
  }, [state?.receivedAt]);
  // A preview must not carry over to the next song.
  useEffect(() => setChosen(null), [state?.currentSongId]);

  const total = state?.totalTime ?? 0;
  const position = chosen ?? elapsed;
  const canSeek = total > 0 && state?.state !== 'stop';
  return (
    <div className="flex w-full items-center gap-3 text-xs text-muted tabular-nums">
      <span className="w-12 text-right">{formatTime(position)}</span>
      <Slider
        aria-label={t.player.seek}
        aria-valuetext={t.player.seekPosition(formatTime(position), formatTime(total))}
        className="min-w-0 flex-1"
        value={Math.floor(position)}
        max={total}
        disabled={!canSeek}
        onSlide={setChosen}
        onCommit={(seconds) => {
          setChosen(seconds);
          setCommitted(true);
          seek.mutate(seconds);
        }}
      />
      <span className="w-12">{total > 0 ? formatTime(total) : '–:––'}</span>
    </div>
  );
}
