import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation } from '@tanstack/react-query';
import { GripVertical, ListStart, Trash2, Volume2 } from 'lucide-react';
import { call } from '../../api/client';
import type { QueueSong } from '../../api/types';
import { ActionTitle } from '../../components/action-title';
import { Cover } from '../../components/cover';
import { IconButton } from '../../components/icon-button';
import { t } from '../../i18n';
import { formatTime } from '../../lib/format-time';
import { songArtist, songTitle } from '../../lib/song-text';
import { DownloadButton } from '../songs/download';
import { EditNameButton } from '../songs/edit-name';
import { useNamedSong } from '../songs/use-named-song';

interface Props {
  song: QueueSong;
  current: boolean;
  random: boolean;
}

export function QueueRow({ song: listed, current, random }: Props) {
  const song = useNamedSong(listed);
  const title = songTitle(song);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: song.id,
  });
  const play = useMutation({ mutationFn: () => call('PLAYER_PLAY_SONG', { songId: song.id }) });
  const remove = useMutation({ mutationFn: () => call('QUEUE_RM_IDS', { songIds: [song.id] }) });
  // In random order the position doesn't decide what plays next, the priority does.
  const playNext = useMutation({
    mutationFn: () =>
      random
        ? call('QUEUE_PRIO_SET_HIGHEST', { songIds: [song.id] })
        : call('QUEUE_MOVE_RELATIVE', { songIds: [song.id], to: 0, whence: 1 }),
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      aria-current={current ? 'true' : undefined}
      className={`group flex items-center gap-2 rounded-lg pr-1 ${current ? 'bg-surface' : 'hover:bg-surface'} ${
        isDragging ? 'relative z-10 bg-raised shadow-lg' : ''
      }`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={t.queue.move(title)}
        className="grid h-14 w-8 max-md:w-11 shrink-0 cursor-grab touch-none place-items-center text-muted"
      >
        <GripVertical size={16} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => play.mutate()}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
      >
        <Cover uri={song.uri} small className="size-10 rounded" />
        <span className="min-w-0 flex-1 text-sm">
          <span className={`block truncate font-medium ${current ? 'text-accent' : ''}`}><ActionTitle action={t.queue.playSong} title={title} /></span>
          <span className="block truncate text-muted">{songArtist(song)}</span>
        </span>
        {current && <Volume2 size={16} className="shrink-0 text-accent" aria-hidden />}
        {/* myMPD reports 0 for streams that haven't played yet. */}
        {song.Duration > 0 && (
          <span className="shrink-0 text-xs text-muted tabular-nums">{formatTime(song.Duration)}</span>
        )}
      </button>
      <div className="flex shrink-0 text-muted">
        {/* Phones have no room for these. The page of the current song has them too. */}
        <EditNameButton song={song} className="max-md:hidden" />
        <DownloadButton uri={song.uri} title={title} className="max-md:hidden" />
        {!current && (
          <IconButton icon={ListStart} size={18} label={t.queue.playNext(title)} onClick={() => playNext.mutate()} />
        )}
        <IconButton icon={Trash2} size={18} label={t.queue.remove(title)} onClick={() => remove.mutate()} />
      </div>
    </li>
  );
}
