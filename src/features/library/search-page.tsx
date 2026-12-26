import { useInfiniteQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { searchQuery } from '../../api/library-queries';
import type { Song } from '../../api/types';
import { LoadMore } from '../../components/load-more';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { navigate, pathTo } from '../../lib/router';
import { SongRow } from '../songs/song-row';

const TYPING_PAUSE_MS = 300;

/** The two searches behind each page often find the same song. */
export function uniqueSongs(songs: Song[]): Song[] {
  return [...new Map(songs.map((song) => [song.uri, song])).values()];
}

export function SearchPage({ text }: { text: string }) {
  const [typed, setTyped] = useState(text);
  const query = useInfiniteQuery(searchQuery(text));
  const songs = uniqueSongs(query.data?.pages.flatMap((page) => page.data) ?? []);

  // The address holds the search, so reloading and going back keep the results.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastSearch = useRef(text);
  function type(value: string): void {
    setTyped(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const next = value.trim();
      lastSearch.current = next;
      navigate(next ? pathTo('search', next) : pathTo('search'), { replace: true });
    }, TYPING_PAUSE_MS);
  }
  useEffect(() => () => clearTimeout(timer.current), []);

  // A link or the back button changed the address, not typing.
  useEffect(() => {
    if (text === lastSearch.current) return;
    clearTimeout(timer.current);
    lastSearch.current = text;
    setTyped(text);
  }, [text]);

  return (
    <>
      <h1 className="sr-only">{t.nav.search}</h1>
      <div className="mb-4 flex h-12 items-center gap-3 rounded-full border border-line bg-surface px-4 focus-within:border-accent max-md:mx-2">
        <Search size={18} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          autoFocus
          autoComplete="off"
          aria-label={t.search.label}
          placeholder={t.search.placeholder}
          value={typed}
          onChange={(event) => type(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
        />
      </div>
      {text === '' ? (
        <p className="px-4 py-12 text-center text-muted">{t.search.hint}</p>
      ) : (
        <div role="status">
          <QueryStatus query={query} isEmpty={songs.length === 0} emptyText={t.search.none(text)} />
        </div>
      )}
      <ul>
        {songs.map((song) => (
          <SongRow key={song.uri} song={song} />
        ))}
      </ul>
      <LoadMore query={query} />
    </>
  );
}
