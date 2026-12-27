import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { useIsAdmin } from '../../api/account';
import { call } from '../../api/client';
import { currentSongQuery, playerStateQuery, serverInfoQuery } from '../../api/queries';
import type { LyricsText } from '../../api/types';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { PageLink, pathTo } from '../../lib/router';
import { useElapsed } from '../player/progress';
import { currentLine, parseSyncedLyrics } from './lyrics';

/** Follows the song while it plays. Choosing a line jumps to it. */
function SyncedLyrics({ text, playing }: { text: string; playing: boolean }) {
  const lines = useMemo(() => parseSyncedLyrics(text), [text]);
  const { data: state } = useQuery(playerStateQuery);
  const elapsed = useElapsed(state);
  const current = playing ? currentLine(lines, elapsed) : -1;
  const list = useRef<HTMLOListElement>(null);
  const seek = useMutation({
    mutationFn: (seconds: number) => call('PLAYER_SEEK_CURRENT', { seek: Math.floor(seconds), relative: false }),
  });
  useEffect(() => {
    const line = current >= 0 ? (list.current?.children[current] as HTMLElement | undefined) : undefined;
    // Moves only the lyrics. scrollIntoView() would also move the page under someone's finger.
    if (line) list.current!.scrollTop = line.offsetTop - list.current!.clientHeight / 2;
  }, [current]);
  return (
    <ol ref={list} className="relative max-h-[60dvh] overflow-y-auto rounded-xl bg-surface p-4">
      {lines.map((line, index) => (
        <li
          key={`${index} ${line.time}`}
          aria-current={index === current || undefined}
          className={index === current ? 'font-semibold text-accent' : 'text-muted'}
        >
          {playing ? (
            <button type="button" className="min-h-9 w-full text-left" onClick={() => seek.mutate(line.time)}>
              {line.text || '♪'}
            </button>
          ) : (
            <span className="flex min-h-9 items-center">{line.text || '♪'}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function Lyrics({ uri }: { uri: string }) {
  const { data: song } = useQuery(currentSongQuery);
  const query = useQuery({
    queryKey: ['lyrics', uri],
    queryFn: async () => (await call('LYRICS_GET', { uri })).data,
    staleTime: 60_000,
  });
  const { data: server } = useQuery(serverInfoQuery);
  const isAdmin = useIsAdmin();
  const texts: LyricsText[] = Array.isArray(query.data) ? query.data : [];
  return (
    <section aria-label={t.songDetails.lyrics} className="mb-8">
      <h2 className="mb-3 text-lg font-semibold">{t.songDetails.lyrics}</h2>
      <QueryStatus query={query} isEmpty={texts.length === 0} emptyText={t.songDetails.noLyrics} />
      {query.isSuccess && texts.length === 0 && isAdmin && server && !server.hasFolder && (
        <p className="text-center text-sm">
          <PageLink href={pathTo('settings', 'server')} className="text-accent underline">
            {t.songDetails.setFolder}
          </PageLink>
        </p>
      )}
      {texts.map(({ synced, lang, desc, text }, index) => (
        <div key={index} className="mb-6">
          {(desc || lang) && <p className="mb-2 text-sm text-muted">{[desc, lang].filter(Boolean).join(' · ')}</p>}
          {synced ? (
            <SyncedLyrics text={text} playing={song?.uri === uri} />
          ) : (
            <p className="rounded-xl bg-surface p-4 whitespace-pre-line">{text}</p>
          )}
        </div>
      ))}
    </section>
  );
}
