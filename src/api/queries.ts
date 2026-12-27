import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { call } from './client';
import type { PlayerState, SettingValues, TimedPlayerState } from './types';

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
    const { triggerEvents = {}, scriptsUri, scriptsImportUri, partition, features, tagList = [] } = await call('SETTINGS_GET');
    return {
      triggerEvents,
      scriptsUri,
      scriptsImportUri,
      presets: partition.presets ?? [],
      hasStickers: features?.featStickers ?? false,
      /** Whether myMPD can read the music folder itself. */
      hasFolder: features?.featLibrary ?? false,
      tags: tagList,
    };
  },
  staleTime: 60_000,
});

/** Everything on the settings pages. Always read again, so a form starts from what is on the server now. */
export const settingsQuery = queryOptions({
  queryKey: ['settings'],
  queryFn: async () => {
    const settings = (await call('SETTINGS_GET')) as unknown as Record<string, unknown>;
    return { ...settings, ...(settings.partition as object) } as SettingValues & { presets?: string[] };
  },
  staleTime: 0,
  gcTime: 0,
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
