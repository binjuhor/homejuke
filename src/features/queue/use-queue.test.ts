import { expect, it } from 'vitest';
import type { QueuePage, QueueSong } from '../../api/types';
import { moveInQueue, moveParams, queueSongs, type QueueData } from './use-queue';

const song = (id: number, Pos: number): QueueSong => ({
  id,
  Pos,
  uri: `${id}.mp3`,
  Title: '',
  Artist: [],
  Album: '',
  Duration: 1,
});
const page = (data: QueueSong[], offset: number): QueuePage => ({
  data,
  offset,
  returnedEntities: data.length,
  totalEntities: 4,
  totalTime: 4,
});
const data: QueueData = {
  pages: [page([song(10, 0), song(11, 1)], 0), page([song(12, 2), song(13, 3)], 2)],
  pageParams: [0, 2],
};

it('moves a song across pages and renumbers positions', () => {
  const moved = moveInQueue(data, 0, 3);
  expect(queueSongs(moved).map(({ id, Pos }) => [id, Pos])).toEqual([
    [11, 0],
    [12, 1],
    [13, 2],
    [10, 3],
  ]);
  expect(moved.pages.map((p) => p.data.length)).toEqual([2, 2]);
  expect(queueSongs(data)[0]?.id).toBe(10);
});

it('asks myMPD for the right place in both directions', () => {
  const songs = queueSongs(data);
  expect(moveParams(songs, 0, 3)).toEqual({ from: 0, to: 4 });
  expect(moveParams(songs, 3, 1)).toEqual({ from: 3, to: 1 });
});
