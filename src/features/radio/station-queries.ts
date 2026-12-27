import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { call } from '../../api/client';
import { loadAll, nextOffset, PAGE_SIZE } from '../../api/pages';
import type { Station } from '../../api/types';
import { contains } from '../../lib/mpd-expression';

const search = (text: string, offset: number) => ({
  offset,
  limit: PAGE_SIZE,
  expression: text ? contains('any', text) : '',
  sort: 'Name' as const,
  sortdesc: false,
});

/** Stations from WebradioDB. The server keeps its own copy of that list. */
export const stationsQuery = (text: string) =>
  infiniteQueryOptions({
    queryKey: ['stations', text],
    queryFn: ({ pageParam }) => call('WEBRADIODB_SEARCH', search(text, pageParam)),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
    staleTime: 60_000,
  });

export const favouriteStationsQuery = queryOptions({
  queryKey: ['favourite-stations'],
  queryFn: () => loadAll<Station>((offset) => call('WEBRADIO_FAVORITE_SEARCH', search('', offset))),
  // myMPD sends no event when these change.
  refetchOnWindowFocus: true,
  staleTime: 0,
});
