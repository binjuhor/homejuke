import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { call } from '../../api/client';
import { albumQuery, songsQuery } from '../../api/library-queries';
import type { BrowseTag } from '../../api/types';
import { Cover } from '../../components/cover';
import { LoadMore } from '../../components/load-more';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { equals } from '../../lib/mpd-expression';
import { PageLink, pathTo } from '../../lib/router';
import { PinButton } from '../home/pin-button';
import { SongRow } from '../songs/song-row';
import { CollectionHeader } from './collection-header';
import { AlbumGrid, FolderList } from './library-page';
import { UploadButton } from './upload-button';

export function AlbumPage({ id }: { id: string }) {
  const album = useQuery(albumQuery(id));
  const songs = album.data?.data ?? [];
  return (
    <>
      {album.data && (
        <CollectionHeader
          title={album.data.Album || t.library.unknownAlbum}
          subtitle={[album.data.AlbumArtist?.join(', '), t.queue.count(songs.length)].filter(Boolean).join(' · ')}
          cover={<Cover uri={songs[0]?.uri} className="size-36 rounded-lg sm:size-48" />}
          add={(play) => call('QUEUE_APPEND_ALBUMS', { albumids: [id], play })}
        >
          <PinButton
            name={album.data.Album || t.library.unknownAlbum}
            cmd="appendPlayQueue"
            options={['album', id]}
          />
        </CollectionHeader>
      )}
      <QueryStatus query={album} isEmpty={songs.length === 0} />
      <ul>
        {songs.map((song) => (
          <SongRow key={song.uri} song={song} />
        ))}
      </ul>
    </>
  );
}

export function TagPage({ tag, value }: { tag: BrowseTag; value: string }) {
  const expression = equals(tag, value);
  const query = useInfiniteQuery(songsQuery(expression));
  const songs = query.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <CollectionHeader
        title={value}
        add={(play) => call('QUEUE_APPEND_SEARCH', { expression, sort: 'Title', sortdesc: false, play })}
      />
      <h2 className="mb-3 px-2 text-lg font-semibold">{t.library.albums}</h2>
      <AlbumGrid expression={expression} emptyText={t.library.noAlbums} />
      <h2 className="mt-8 mb-3 px-2 text-lg font-semibold">{t.library.songs}</h2>
      <QueryStatus query={query} isEmpty={songs.length === 0} />
      <ul>
        {songs.map((song) => (
          <SongRow key={song.uri} song={song} />
        ))}
      </ul>
      <LoadMore query={query} />
    </>
  );
}

export function FolderPage({ path }: { path: string }) {
  const names = path.split('/');
  return (
    <>
      <nav aria-label={t.library.path} className="mb-2 flex flex-wrap items-center gap-x-2 px-2 text-sm text-muted">
        <PageLink href={pathTo('library', 'folders')} className="py-2 underline">
          {t.library.topFolder}
        </PageLink>
        {names.slice(0, -1).map((name, index) => (
          <span key={index} className="flex gap-2">
            <span aria-hidden>/</span>
            <PageLink href={pathTo('folder', names.slice(0, index + 1).join('/'))} className="underline">
              {name}
            </PageLink>
          </span>
        ))}
      </nav>
      <CollectionHeader
        title={names.at(-1) ?? path}
        add={(play) => call('QUEUE_APPEND_URIS', { uris: [path], play })}
      >
        <UploadButton folder={path} />
      </CollectionHeader>
      <FolderList key={path} path={path} />
    </>
  );
}
