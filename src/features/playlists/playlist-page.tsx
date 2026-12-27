import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, RefreshCw, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ApiError, call } from '../../api/client';
import { playlistSongs, playlistSongsQuery } from '../../api/library-queries';
import type { PlaylistSong } from '../../api/types';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { LoadMore } from '../../components/load-more';
import { QueryStatus } from '../../components/query-status';
import { FAVOURITES } from '../../config';
import { t } from '../../i18n';
import { navigate, pathTo } from '../../lib/router';
import { PinButton } from '../home/pin-button';
import { CollectionHeader } from '../library/collection-header';
import { SmartPlaylistForm } from '../smart-playlists/smart-playlist-form';
import { SongRow } from '../songs/song-row';

function PlaylistMenu({ name }: { name: string }) {
  const client = useQueryClient();
  const [open, setOpen] = useState<'rename' | 'remove' | null>(null);
  const leaveTo = (href: string) => {
    void client.invalidateQueries({ queryKey: ['playlists'] });
    navigate(href, { replace: true });
  };
  const rename = useMutation({
    mutationFn: (newName: string) => call('PLAYLIST_RENAME', { plist: name, newName }),
    onSuccess: (_result, newName) => leaveTo(pathTo('playlist', newName)),
  });
  const remove = useMutation({
    mutationFn: () => call('PLAYLIST_RM', { plists: [name] }),
    onSuccess: () => leaveTo(pathTo('library', 'playlists')),
  });
  return (
    <>
      <IconButton icon={Pencil} size={18} label={t.playlist.rename} onClick={() => setOpen('rename')} />
      <IconButton icon={Trash2} size={18} label={t.playlist.remove} onClick={() => setOpen('remove')} />
      {open === 'rename' && (
        <Dialog
          title={t.playlist.rename}
          confirmLabel={t.common.save}
          onClose={() => setOpen(null)}
          onConfirm={(form) => {
            const newName = String(form.get('name')).trim();
            if (newName !== name) rename.mutate(newName);
          }}
        >
          <label className="text-sm">
            {t.queue.playlistName}
            <input name="name" required pattern=".*\S.*" autoFocus defaultValue={name} autoComplete="off" className={fieldClass} />
          </label>
        </Dialog>
      )}
      {open === 'remove' && (
        <Dialog
          title={t.playlist.removeQuestion(name)}
          confirmLabel={t.playlist.remove}
          onClose={() => setOpen(null)}
          onConfirm={() => remove.mutate()}
        >
          <p className="text-sm text-muted">{t.playlist.removeDetail}</p>
        </Dialog>
      )}
    </>
  );
}

function SmartPlaylistMenu({ name }: { name: string }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const rules = useQuery({
    queryKey: ['smart-playlist', name],
    queryFn: () => call('SMARTPLS_GET', { plist: name }),
    enabled: editing,
    staleTime: 0,
    gcTime: 0,
  });
  const update = useMutation({
    mutationFn: () => call('SMARTPLS_UPDATE', { plist: name }),
    onSettled: () => client.invalidateQueries({ queryKey: ['playlist-songs', name] }),
  });
  return (
    <>
      <IconButton
        icon={SlidersHorizontal}
        size={18}
        label={t.smartPlaylist.edit}
        disabled={editing && !rules.data && !rules.isError}
        onClick={() => setEditing(true)}
      />
      <IconButton
        icon={RefreshCw}
        size={18}
        label={t.smartPlaylist.update}
        disabled={update.isPending}
        onClick={() => update.mutate()}
      />
      {editing && rules.isError && (
        <span role="alert" className="self-center text-sm text-accent">
          {rules.error.message}
        </span>
      )}
      {editing && rules.data && <SmartPlaylistForm playlist={rules.data} onClose={() => setEditing(false)} />}
    </>
  );
}

export function PlaylistPage({ name }: { name: string }) {
  const client = useQueryClient();
  const query = useInfiniteQuery(playlistSongsQuery(name));
  // Favourites don't exist until something is added, and any playlist can be deleted on another device.
  const missing = query.error instanceof ApiError && query.error.message.includes('No such playlist');
  const songs = missing ? [] : (query.data?.pages.flatMap((page) => page.data) ?? []);
  const smart = query.data?.pages[0]?.smartpls ?? false;
  const isFavourites = name === FAVOURITES;
  const removeSong = useMutation({
    scope: { id: `playlist ${name}` },
    mutationFn: async (song: PlaylistSong) => {
      // myMPD removes by position, which is outdated if the playlist changed on another device.
      const [current] = (await playlistSongs(name, song.Pos)).data;
      if (current?.uri !== song.uri) throw new ApiError(t.playlist.changed);
      await call('PLAYLIST_CONTENT_RM_POSITIONS', { plist: name, positions: [song.Pos] });
    },
    onSettled: () => {
      for (const key of ['playlist-songs', 'favourites']) void client.invalidateQueries({ queryKey: [key] });
    },
  });
  return (
    <>
      <CollectionHeader
        title={name}
        subtitle={smart ? t.playlist.smart : undefined}
        add={songs.length > 0 ? (play) => call('QUEUE_APPEND_PLAYLISTS', { plists: [name], play }) : undefined}
      >
        {query.isSuccess && (
          <PinButton
            name={name}
            cmd="appendPlayQueue"
            options={[smart ? 'smartpls' : 'plist', name]}
          />
        )}
        {smart && <SmartPlaylistMenu name={name} />}
        {!isFavourites && query.isSuccess && <PlaylistMenu name={name} />}
      </CollectionHeader>
      {missing ? (
        <p className="px-4 py-12 text-center text-muted">{isFavourites ? t.playlist.noFavourites : t.playlist.missing}</p>
      ) : (
        <QueryStatus
          query={query}
          isEmpty={songs.length === 0}
          emptyText={isFavourites ? t.playlist.noFavourites : undefined}
        />
      )}
      <ul>
        {songs.map((song) => (
          <SongRow
            key={`${song.Pos} ${song.uri}`}
            song={song}
            action={(title) =>
              // Favourites are removed with the heart.
              !smart &&
              !isFavourites && (
                <IconButton
                  icon={X}
                  size={18}
                  label={t.playlist.removeSong(title)}
                  // Positions shift after each removal, so wait for the updated list.
                  disabled={removeSong.isPending || query.isFetching}
                  onClick={() => removeSong.mutate(song)}
                />
              )
            }
          />
        ))}
      </ul>
      <LoadMore query={query} />
    </>
  );
}
