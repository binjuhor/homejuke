import { useMutation } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { call } from '../../api/client';
import type { Song } from '../../api/types';
import { Cover } from '../../components/cover';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { formatTime } from '../../lib/format-time';
import { songArtist, songTitle } from '../../lib/song-text';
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
        aria-label={t.song.play(title)}
        onClick={() => add.mutate(true)}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
      >
        <Cover uri={song.uri} small className="size-10 rounded" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate font-medium">{title}</span>
          <span className="block truncate text-muted">{songArtist(song)}</span>
        </span>
        {song.Duration > 0 && (
          <span className="shrink-0 text-xs text-muted tabular-nums max-sm:hidden">{formatTime(song.Duration)}</span>
        )}
      </button>
      <div className="flex shrink-0 text-muted max-sm:-space-x-1">
        <FavouriteButton uri={song.uri} title={title} />
        <IconButton icon={ListPlus} size={18} label={t.song.queue(title)} onClick={() => add.mutate(false)} />
        <PlaylistButton uri={song.uri} title={title} />
        <DetailsLink uri={song.uri} title={title} className="hover:text-ink max-sm:hidden" />
        {action?.(title)}
      </div>
    </li>
  );
}
