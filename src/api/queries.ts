import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { call } from './client';
import type { PlayerState, TimedPlayerState } from './types';

const QUEUE_PAGE_SIZE = 100;

export function withArrivalTime(state: PlayerState): TimedPlayerState {
  return { ...state, receivedAt: Date.now() };
}

// Live updates keep these fresh, so they never go stale on their own.
export const playerStateQuery = queryOptions({
  queryKey: ['player-state'],
  queryFn: async ({ client, queryKey }) => {
    const startedAt = Date.now();
    const fetched = withArrivalTime(await call('PLAYER_STATE'));
    // A live update that arrived during the request is newer than its reply.
    const live = client.getQueryState<TimedPlayerState>(queryKey);
    return live?.data && live.dataUpdatedAt >= startedAt ? live.data : fetched;
  },
  staleTime: Infinity,
});

export const currentSongQuery = queryOptions({
  queryKey: ['current-song'],
  queryFn: () => call('PLAYER_CURRENT_SONG'),
  staleTime: Infinity,
});

export const optionsQuery = queryOptions({
  queryKey: ['options'],
  queryFn: async () => (await call('SETTINGS_GET')).partition,
  staleTime: Infinity,
});

/** Parts of the settings that only change when myMPD is updated or set up differently. */
export const serverInfoQuery = queryOptions({
  queryKey: ['server-info'],
  queryFn: async () => {
    const { triggerEvents = {}, scriptsUri, scriptsImportUri, partition } = await call('SETTINGS_GET');
    return { triggerEvents, scriptsUri, scriptsImportUri, presets: partition.presets ?? [] };
  },
  staleTime: 60_000,
});

export const queueQuery = infiniteQueryOptions({
  queryKey: ['queue'],
  queryFn: ({ pageParam }) =>
    call('QUEUE_SEARCH', {
      offset: pageParam,
      limit: QUEUE_PAGE_SIZE,
      sort: 'Priority',
      sortdesc: false,
      expression: '',
      fields: ['Title', 'Artist', 'Album', 'Duration'],
    }),
  initialPageParam: 0,
  getNextPageParam: (page) => {
    const next = page.offset + page.returnedEntities;
    return page.returnedEntities > 0 && next < page.totalEntities ? next : undefined;
  },
  staleTime: Infinity,
});
