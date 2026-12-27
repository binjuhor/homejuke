import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronRight, Folder, Heart, ListMusic, Sparkles } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { albumsQuery, folderQuery, playlistsQuery, recentQuery, tagsQuery } from '../../api/library-queries';
import type { BrowseTag } from '../../api/types';
import { Cover } from '../../components/cover';
import { LoadMore } from '../../components/load-more';
import { PageTabs } from '../../components/page-tabs';
import { QueryStatus } from '../../components/query-status';
import { FAVOURITES } from '../../config';
import { t } from '../../i18n';
import { PageLink, pathTo } from '../../lib/router';
import { AddButton } from '../scripts/add-button';
import { SmartPlaylistForm } from '../smart-playlists/smart-playlist-form';
import { SongRow } from '../songs/song-row';
import { UploadButton } from './upload-button';

const TABS = ['playlists', 'albums', 'artists', 'genres', 'folders', 'recent'] as const;
type Tab = (typeof TABS)[number];

export function LinkRow({ href, icon, children }: { href: string; icon: ReactNode; children: ReactNode }) {
  return (
    <li>
      <PageLink href={href} className="flex min-h-14 items-center gap-3 rounded-lg px-3 hover:bg-surface">
        <span className="grid size-10 shrink-0 place-items-center rounded bg-surface text-muted" aria-hidden>
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{children}</span>
        <ChevronRight size={16} className="text-muted" aria-hidden />
      </PageLink>
    </li>
  );
}

export function AlbumGrid({ expression, emptyText }: { expression?: string; emptyText?: string }) {
  const albums = useInfiniteQuery(albumsQuery(expression));
  const items = albums.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <QueryStatus query={albums} isEmpty={items.length === 0} emptyText={emptyText} />
      <ul className="grid grid-cols-2 gap-4 px-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {items.map((album) => (
          <li key={album.AlbumId}>
            <PageLink href={pathTo('album', album.AlbumId)} className="block rounded-lg text-sm">
              <Cover uri={album.FirstSongUri} className="mb-2 aspect-square w-full rounded-lg" />
              <span className="block truncate font-medium">{album.Album || t.library.unknownAlbum}</span>
              <span className="block truncate text-muted">{album.AlbumArtist?.join(', ')}</span>
            </PageLink>
          </li>
        ))}
      </ul>
      <LoadMore query={albums} />
    </>
  );
}

function Playlists() {
  const playlists = useQuery(playlistsQuery);
  const others = playlists.data?.filter((playlist) => playlist.uri !== FAVOURITES) ?? [];
  const [adding, setAdding] = useState(false);
  return (
    <>
      <AddButton icon={Sparkles} onClick={() => setAdding(true)}>
        {t.smartPlaylist.add}
      </AddButton>
      {adding && <SmartPlaylistForm playlist={null} onClose={() => setAdding(false)} />}
      <ul>
        <LinkRow href={pathTo('playlist', FAVOURITES)} icon={<Heart size={18} />}>
          {FAVOURITES}
        </LinkRow>
        {others.map((playlist) => (
          <LinkRow
            key={playlist.uri}
            href={pathTo('playlist', playlist.uri)}
            icon={playlist.Type === 'smartpls' ? <Sparkles size={18} /> : <ListMusic size={18} />}
          >
            {playlist.Name}
          </LinkRow>
        ))}
      </ul>
      <QueryStatus query={playlists} isEmpty={others.length === 0} emptyText={t.playlist.none} />
    </>
  );
}

function Tags({ tag }: { tag: BrowseTag }) {
  const tags = useInfiniteQuery(tagsQuery(tag));
  const values = tags.data?.pages.flatMap((page) => page.data.map((entry) => entry.Value)).filter(Boolean) ?? [];
  return (
    <>
      <QueryStatus query={tags} isEmpty={values.length === 0} emptyText={t.library.noTags} />
      <ul>
        {values.map((value) => (
          <LinkRow key={value} href={pathTo('tag', tag, value)} icon={value.charAt(0).toUpperCase()}>
            {value}
          </LinkRow>
        ))}
      </ul>
      <LoadMore query={tags} />
    </>
  );
}

export function FolderList({ path }: { path: string }) {
  const folder = useInfiniteQuery(folderQuery(path));
  const entries = folder.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <QueryStatus query={folder} isEmpty={entries.length === 0} />
      <ul>
        {entries.map((entry) => {
          if (entry.Type === 'song') return <SongRow key={entry.uri} song={entry} />;
          if (entry.Type !== 'dir') return null; // Playlist files have their own tab.
          return (
            <LinkRow key={entry.uri} href={pathTo('folder', entry.uri)} icon={<Folder size={18} />}>
              {entry.name}
            </LinkRow>
          );
        })}
      </ul>
      <LoadMore query={folder} />
    </>
  );
}

function Recent() {
  const recent = useInfiniteQuery(recentQuery);
  const songs = recent.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <QueryStatus query={recent} isEmpty={songs.length === 0} emptyText={t.library.noRecent} />
      <ul>
        {songs.map((song) => (
          <SongRow key={`${song.LastPlayed} ${song.uri}`} song={song} />
        ))}
      </ul>
      <LoadMore query={recent} />
    </>
  );
}

function renderTab(tab: Tab): ReactNode {
  switch (tab) {
    case 'playlists':
      return <Playlists />;
    case 'albums':
      return <AlbumGrid emptyText={t.library.noAlbums} />;
    case 'artists':
      return <Tags key="artists" tag="Artist" />;
    case 'genres':
      return <Tags key="genres" tag="Genre" />;
    case 'folders':
      return <FolderList path="" />;
    case 'recent':
      return <Recent />;
  }
}

export function LibraryPage({ tab: requested }: { tab: string | undefined }) {
  const tab = TABS.find((name) => name === requested) ?? 'playlists';
  return (
    <>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-2">
        <h1 className="text-2xl font-bold">{t.library.title}</h1>
        <UploadButton folder="" />
      </div>
      <PageTabs
        label={t.library.title}
        tabs={TABS}
        current={tab}
        names={t.library.tabs}
        hrefOf={(name) => pathTo('library', name)}
      />
      {renderTab(tab)}
    </>
  );
}
