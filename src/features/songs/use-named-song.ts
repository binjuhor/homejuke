import { queryOptions, useQuery } from '@tanstack/react-query';
import type { CurrentSong } from '../../api/types';
import { createLimit } from '../../lib/limit';
import { unnamedNctSong } from '../../lib/song-text';

interface NctInfo {
  title: string;
  artist: string;
}

// Browsers allow about six requests at once. Leave room for the player controls.
const limit = createLimit(2);

const nctInfoQuery = (link: string | null) =>
  queryOptions({
    queryKey: ['nct-info', link],
    queryFn: ({ signal }) =>
      limit(async (): Promise<NctInfo | null> => {
        // Skip songs that left the screen while waiting, so visible ones get their turn.
        signal.throwIfAborted();
        const response = await fetch(`/nct-info?url=${encodeURIComponent(link!)}`, { signal });
        // The song may be gone, or this server may not use NhacCuaTui. It keeps its general name.
        return response.ok ? ((await response.json()) as NctInfo) : null;
      }),
    enabled: link !== null,
    staleTime: ({ state }) => (state.data ? Infinity : 60_000),
    gcTime: 60 * 60_000,
  });

/** Fills in title and artist of an NCT song that hasn't played yet, which myMPD doesn't know. */
export function useNamedSong<T extends CurrentSong | undefined>(song: T): T {
  const link = unnamedNctSong(song);
  const { data } = useQuery(nctInfoQuery(link));
  return song && link && data ? { ...song, Title: data.title, Artist: data.artist ? [data.artist] : [] } : song;
}
