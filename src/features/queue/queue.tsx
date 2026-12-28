import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { optionsQuery, playerStateQuery, queueQuery } from '../../api/queries';
import { LoadMore } from '../../components/load-more';
import { t } from '../../i18n';
import { songTitle } from '../../lib/song-text';
import { useLinkServices } from '../add-link/use-link-services';
import { QueueActions } from './queue-actions';
import { QueueRow } from './queue-row';
import { queueSongs, useMoveSong } from './use-queue';

export function Queue() {
  const linkServices = useLinkServices();
  const { data: state } = useQuery(playerStateQuery);
  const { data: options } = useQuery(optionsQuery);
  const queue = useInfiniteQuery(queueQuery);
  const songs = queueSongs(queue.data);
  const total = queue.data?.pages.at(-1)?.totalEntities ?? 0;
  const move = useMoveSong();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const indexOf = (id: UniqueIdentifier) => songs.findIndex((song) => song.id === id);
  const titleOf = (id: UniqueIdentifier) => {
    const song = songs[indexOf(id)];
    return song ? songTitle(song) : '';
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => t.queue.picked(titleOf(active.id)),
    onDragOver: ({ active, over }) => over ? t.queue.movedTo(titleOf(active.id), indexOf(over.id) + 1) : undefined,
    onDragEnd: ({ active, over }) => over ? t.queue.dropped(titleOf(active.id), indexOf(over.id) + 1) : undefined,
    onDragCancel: ({ active }) => t.queue.dragCancelled(titleOf(active.id)),
  };

  function onDragEnd({ active, over }: DragEndEvent): void {
    if (!over || active.id === over.id) return;
    const from = indexOf(active.id);
    const to = indexOf(over.id);
    // Someone else may have removed either song during the drag.
    if (from >= 0 && to >= 0) move.mutate({ songs, from, to });
  }

  return (
    <section aria-labelledby="queue-title" className="px-2 py-6 md:px-0">
      <header className="mb-2 flex min-h-10 items-center justify-between gap-4 pr-1 pl-3">
        <h2 id="queue-title" className="text-lg font-semibold whitespace-nowrap">
          {t.queue.title}
          {total > 0 && <span className="block text-sm font-normal text-muted sm:ml-3 sm:inline">{t.queue.count(total)}</span>}
        </h2>
        {total > 0 && <QueueActions hasCurrent={(state?.currentSongId ?? -1) >= 0} />}
      </header>
      {queue.isError && !queue.data && (
        <p className="px-3 py-8 text-center text-muted">
          {t.errors.loadQueue}{' '}
          <button type="button" className="text-accent underline" onClick={() => void queue.refetch()}>
            {t.errors.retry}
          </button>
        </p>
      )}
      {queue.isSuccess && total === 0 && (
        <div className="rounded-xl border border-dashed border-line px-6 py-12 text-center">
          <p className="font-medium">{t.queue.empty}</p>
          <p className="mt-1 text-sm text-muted">{linkServices.length > 0 ? t.queue.emptyHintLink : t.queue.emptyHint}</p>
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{ announcements, screenReaderInstructions: { draggable: t.queue.dragHelp } }}
      >
        <SortableContext items={songs} strategy={verticalListSortingStrategy}>
          <ol>
            {songs.map((song) => (
              <QueueRow
                key={song.id}
                song={song}
                current={song.id === state?.currentSongId}
                random={options?.random ?? false}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <LoadMore query={queue} />
    </section>
  );
}
