import { type InfiniteData, useMutation, useQueryClient } from '@tanstack/react-query';
import { call } from '../../api/client';
import { queueQuery } from '../../api/queries';
import type { QueuePage, QueueSong } from '../../api/types';

export type QueueData = InfiniteData<QueuePage, number>;

export function queueSongs(data: QueueData | undefined): QueueSong[] {
  return data?.pages.flatMap((page) => page.data) ?? [];
}

/** Moves a song within the loaded pages, keeping page sizes and positions correct. */
export function moveInQueue(data: QueueData, from: number, to: number): QueueData {
  const songs = queueSongs(data);
  const positions = songs.map((song) => song.Pos);
  const [moved] = songs.splice(from, 1);
  if (!moved) return data;
  songs.splice(to, 0, moved);
  const renumbered = songs.map((song, index) => ({ ...song, Pos: positions[index]! }));
  let start = 0;
  const pages = data.pages.map((page) => {
    const slice = renumbered.slice(start, start + page.data.length);
    start += page.data.length;
    return { ...page, data: slice };
  });
  return { ...data, pages };
}

/** myMPD inserts before "to", counted while the song is still in its old place. */
export function moveParams(songs: QueueSong[], from: number, to: number): { from: number; to: number } {
  const target = songs[to]!.Pos;
  return { from: songs[from]!.Pos, to: to > from ? target + 1 : target };
}

/** from and to are indexes in the loaded list. */
export function useMoveSong() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ songs, from, to }: { songs: QueueSong[]; from: number; to: number }) =>
      call('QUEUE_MOVE_POSITION', moveParams(songs, from, to)),
    onMutate: async ({ from, to }) => {
      await client.cancelQueries({ queryKey: queueQuery.queryKey });
      client.setQueryData(queueQuery.queryKey, (data) => data && moveInQueue(data, from, to));
    },
    // The server's order wins, including when someone else moved songs meanwhile.
    onSettled: () => client.invalidateQueries({ queryKey: queueQuery.queryKey }),
  });
}
