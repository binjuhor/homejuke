import { useMutation } from '@tanstack/react-query';
import { Download, EllipsisVertical, Info, ListMusic, ListPlus, Pencil } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { call } from '../../api/client';
import type { Song } from '../../api/types';
import { ActionSheet } from '../../components/action-sheet';
import { ActionTitle } from '../../components/action-title';
import { Cover } from '../../components/cover';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { formatTime } from '../../lib/format-time';
import { navigate, pathTo } from '../../lib/router';
import { songArtist, songTitle } from '../../lib/song-text';
import { AddToPlaylist } from '../playlists/add-to-playlist';
import { canDownload, download, DownloadButton } from './download';
import { EditName, EditNameButton, useCanEditName } from './edit-name';
import { DetailsLink, FavouriteButton, PlaylistButton } from './song-buttons';
import { useNamedSong } from './use-named-song';

interface Props {
  song: Song;
  /** Extra button, given the title it should mention. */
  action?: (title: string) => ReactNode;
}

/** A song outside the queue. */
export function SongRow({ song: listed, action }: Props) {
  const song = useNamedSong(listed);
  const title = songTitle(song) || t.song.unknown;
  const [open, setOpen] = useState<'menu' | 'playlist' | 'name' | null>(null);
  const canEditName = useCanEditName(song.uri);
  const isFile = !song.uri.includes('://');
  const add = useMutation({
    mutationFn: (play: boolean) => call('QUEUE_APPEND_URIS', { uris: [song.uri], play }),
    onSuccess: (_result, play) => {
      if (!play) showToast(t.song.queued(title));
    },
  });
  return (
    <li className="flex items-center gap-1 rounded-lg pl-2 hover:bg-surface">
      <button
        type="button"
        onClick={() => add.mutate(true)}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
      >
        <Cover uri={song.uri} small className="size-10 rounded" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate font-medium">
            <ActionTitle action={t.song.play} title={title} />
          </span>
          <span className="block truncate text-muted">{songArtist(song)}</span>
        </span>
        {song.Duration > 0 && (
          <span className="shrink-0 text-xs text-muted tabular-nums max-sm:hidden">{formatTime(song.Duration)}</span>
        )}
      </button>
      <div className="flex shrink-0 text-muted max-sm:-space-x-1">
        <FavouriteButton uri={song.uri} title={title} />
        {/* Phones have no room for these next to the title. */}
        <div className="flex max-md:hidden">
          <IconButton icon={ListPlus} size={18} label={t.song.queue(title)} onClick={() => add.mutate(false)} />
          <PlaylistButton uri={song.uri} title={title} />
          <EditNameButton song={song} />
          <DownloadButton uri={song.uri} title={title} />
          <DetailsLink uri={song.uri} title={title} className="hover:text-ink" />
        </div>
        <IconButton
          icon={EllipsisVertical}
          size={18}
          label={t.song.more(title)}
          onClick={() => setOpen('menu')}
          className="md:hidden"
        />
        {action?.(title)}
      </div>
      {open === 'menu' && (
        <ActionSheet
          title={title}
          // The next dialog opens after this one has closed.
          onClose={() => setOpen((now) => (now === 'menu' ? null : now))}
          actions={[
            { icon: ListPlus, label: t.collection.queue, run: () => add.mutate(false) },
            { icon: ListMusic, label: t.song.choosePlaylist, run: () => setOpen('playlist') },
            ...(canEditName ? [{ icon: Pencil, label: t.song.name.edit, run: () => setOpen('name') }] : []),
            ...(canDownload(song.uri) ? [{ icon: Download, label: t.song.downloadThis, run: () => download(song.uri) }] : []),
            ...(isFile ? [{ icon: Info, label: t.songDetails.title, run: () => navigate(pathTo('song', song.uri)) }] : []),
          ]}
        />
      )}
      {open === 'playlist' && <AddToPlaylist uri={song.uri} title={title} onClose={() => setOpen(null)} />}
      {open === 'name' && <EditName song={song} onClose={() => setOpen(null)} />}
    </li>
  );
}
