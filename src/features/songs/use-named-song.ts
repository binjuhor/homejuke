import { queryOptions, useQuery } from '@tanstack/react-query';
import type { CurrentSong } from '../../api/types';
import { createLimit } from '../../lib/limit';
import { nameSource } from '../../lib/song-text';

interface SongName {
  title: string;
  artist: string;
}

// Browsers allow about six requests at once. Leave room for the player controls.
const limit = createLimit(2);

const songNameQuery = (address: string | null) =>
  queryOptions({
    queryKey: ['song-name', address],
    queryFn: ({ signal }) =>
      limit(async (): Promise<SongName | null> => {
        // Skip songs that left the screen while waiting, so visible ones get their turn.
        signal.throwIfAborted();
        const response = await fetch(address!, { signal });
        // The song may be gone, or its helper may be off. It keeps its general name.
        return response.ok ? ((await response.json()) as SongName) : null;
      }),
    enabled: address !== null,
    staleTime: ({ state }) => (state.data ? Infinity : 60_000),
    gcTime: 60 * 60_000,
  });

/** Fills in title and artist of a song from a link, as long as MPD doesn't know them. */
export function useNamedSong<T extends CurrentSong | undefined>(song: T): T {
  const address = nameSource(song);
  const { data } = useQuery(songNameQuery(address));
  return song && address && data ? { ...song, Title: data.title, Artist: data.artist ? [data.artist] : [] } : song;
}
