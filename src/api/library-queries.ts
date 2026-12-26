import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { FAVOURITES } from '../config';
import { contains } from '../lib/mpd-expression';
import { ApiError, call } from './client';
import { loadAll, nextOffset, PAGE_SIZE } from './pages';
import type { BrowseTag, Page, PlaylistSong, Song } from './types';

const SONG_FIELDS = ['Title', 'Artist', 'Album', 'Duration'];
const paging = { initialPageParam: 0, getNextPageParam: nextOffset, staleTime: 60_000 };
const page = (offset: number) => ({ offset, limit: PAGE_SIZE });

const searchSongs = (expression: string, offset: number, sort = 'Title') =>
  call('DATABASE_SEARCH', { ...page(offset), expression, sort, sortdesc: false, fields: SONG_FIELDS });

/** Tags and file names need separate searches. Files without tags only match by name. */
async function searchEverywhere(text: string, offset: number): Promise<Page<Song>> {
  const [byTag, byName] = await Promise.all([
    searchSongs(contains('any', text), offset),
    searchSongs(contains('filename', text), offset),
  ]);
  return {
    data: [...byTag.data, ...byName.data],
    offset,
    returnedEntities: Math.max(byTag.returnedEntities, byName.returnedEntities),
    totalEntities: -1,
  };
}

export const searchQuery = (text: string) =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['library', 'search', text],
    queryFn: ({ pageParam }) => searchEverywhere(text, pageParam),
    enabled: text !== '',
  });

export const songsQuery = (expression: string) =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['library', 'songs', expression],
    queryFn: ({ pageParam }) => searchSongs(expression, pageParam),
  });

export const albumsQuery = (expression = '') =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['library', 'albums', expression],
    queryFn: ({ pageParam }) =>
      call('DATABASE_ALBUM_LIST', {
        ...page(pageParam),
        expression,
        sort: 'Album',
        sortdesc: false,
        fields: ['Album', 'AlbumArtist'],
      }),
  });

export const albumQuery = (id: string) =>
  queryOptions({
    queryKey: ['library', 'album', id],
    queryFn: () => call('DATABASE_ALBUM_DETAIL', { albumid: id, fields: SONG_FIELDS }),
    staleTime: 60_000,
  });

export const tagsQuery = (tag: BrowseTag) =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['library', 'tags', tag],
    queryFn: ({ pageParam }) => call('DATABASE_TAG_LIST', { ...page(pageParam), searchstr: '', tag, sortdesc: false }),
  });

export const folderQuery = (path: string) =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['library', 'folder', path],
    queryFn: ({ pageParam }) =>
      call('DATABASE_FILESYSTEM_LIST', {
        ...page(pageParam),
        path: path || '/',
        searchstr: '',
        type: 'dir',
        fields: SONG_FIELDS,
      }),
  });

export const recentQuery = infiniteQueryOptions({
  ...paging,
  queryKey: ['recent'],
  queryFn: ({ pageParam }) => call('LAST_PLAYED_LIST', { ...page(pageParam), expression: '', fields: SONG_FIELDS }),
  staleTime: 0,
});

export const playlistsQuery = queryOptions({
  queryKey: ['playlists'],
  queryFn: () =>
    loadAll((offset) =>
      call('PLAYLIST_LIST', { ...page(offset), searchstr: '', type: 0, sort: 'Name', sortdesc: false, fields: [] }),
    ),
  staleTime: 60_000,
});

export const playlistSongs = (plist: string, offset: number) =>
  call('PLAYLIST_CONTENT_LIST', {
    ...page(offset),
    plist,
    expression: '',
    sort: 'Pos',
    sortdesc: false,
    fields: SONG_FIELDS,
  });

export const playlistSongsQuery = (plist: string) =>
  infiniteQueryOptions({
    ...paging,
    queryKey: ['playlist-songs', plist],
    queryFn: ({ pageParam }) => playlistSongs(plist, pageParam),
  });

/** The playlist only exists once something has been added to it. */
export async function loadFavourites(): Promise<PlaylistSong[]> {
  try {
    return await loadAll((offset) => playlistSongs(FAVOURITES, offset));
  } catch (error) {
    if (error instanceof ApiError && error.message.includes('No such playlist')) return [];
    throw error;
  }
}

export const favouritesQuery = queryOptions({
  queryKey: ['favourites'],
  queryFn: async (): Promise<ReadonlySet<string>> => new Set((await loadFavourites()).map((song) => song.uri)),
  staleTime: 60_000,
  structuralSharing: false,
});
