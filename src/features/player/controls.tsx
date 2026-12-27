import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-react';
import type { ReactNode } from 'react';
import { call } from '../../api/client';
import { optionsQuery, playerStateQuery } from '../../api/queries';
import type { PlayerOptions, PlayState, SettingValues } from '../../api/types';
import { IconButton } from '../../components/icon-button';
import { t } from '../../i18n';

export function togglePlay(state: PlayState | undefined): Promise<unknown> {
  if (state === 'play') return call('PLAYER_PAUSE');
  return call(state === 'pause' ? 'PLAYER_RESUME' : 'PLAYER_PLAY');
}

export function PlayButton({ large = false }: { large?: boolean }) {
  const { data: state } = useQuery(playerStateQuery);
  const toggle = useMutation({ mutationFn: () => togglePlay(state?.state) });
  const playing = state?.state === 'play';
  return (
    <IconButton
      icon={playing ? Pause : Play}
      label={playing ? t.player.pause : t.player.play}
      filled
      size={large ? 28 : 20}
      disabled={!state?.queueLength}
      onClick={() => toggle.mutate()}
      className={`bg-accent text-on-accent hover:text-on-accent hover:brightness-110 disabled:hover:text-on-accent ${large ? 'size-16 max-md:size-16' : ''}`}
    />
  );
}

export function SkipButton({ direction }: { direction: 'next' | 'previous' }) {
  const { data: state } = useQuery(playerStateQuery);
  const next = direction === 'next';
  const skip = useMutation({ mutationFn: () => call(next ? 'PLAYER_NEXT' : 'PLAYER_PREV') });
  return (
    <IconButton
      icon={next ? SkipForward : SkipBack}
      label={next ? t.player.next : t.player.previous}
      filled
      disabled={!state || state.currentSongId < 0}
      onClick={() => skip.mutate()}
    />
  );
}

type RepeatMode = 'off' | 'all' | 'one';

export function repeatMode({ repeat, single = '0' }: PlayerOptions): RepeatMode {
  if (!repeat) return 'off';
  return single === '0' ? 'all' : 'one';
}

const nextRepeat: Record<RepeatMode, SettingValues> = {
  off: { repeat: true, single: '0' },
  all: { repeat: true, single: '1' },
  one: { repeat: false, single: '0' },
};

/** Random order and repeat, with other controls between them if given. */
export function ModeButtons({ children }: { children?: ReactNode }) {
  const client = useQueryClient();
  const { data: options } = useQuery(optionsQuery);
  const change = useMutation({
    mutationFn: (changes: SettingValues) => call('PLAYER_OPTIONS_SET', changes),
    onSuccess: () => client.invalidateQueries({ queryKey: optionsQuery.queryKey }),
  });
  const ready = options?.mpdConnected ?? false;
  const random = options?.random ?? false;
  const repeat = options ? repeatMode(options) : 'off';
  return (
    <>
      <IconButton
        icon={Shuffle}
        label={t.player.shuffle}
        aria-pressed={random}
        disabled={!ready}
        onClick={() => change.mutate({ random: !random })}
        className={random ? 'text-accent' : 'text-muted'}
      />
      {children}
      <IconButton
        icon={repeat === 'one' ? Repeat1 : Repeat}
        label={t.player.repeat[repeat]}
        disabled={!ready}
        onClick={() => change.mutate(nextRepeat[repeat])}
        className={repeat === 'off' ? 'text-muted' : 'text-accent'}
      />
    </>
  );
}
