import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ExternalLink, ListMusic, type LucideIcon, SquareTerminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call } from '../../api/client';
import type { HomeIcon } from '../../api/types';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { scriptsQuery } from '../scripts/scripts-query';
import { useRunScript } from '../scripts/use-run-script';
import { type Action, actionOf, checkPosition, homeIconsQuery } from './home-icons';

const icons: Record<Action['kind'], LucideIcon> = {
  script: SquareTerminal,
  queue: ListMusic,
  link: ExternalLink,
  classic: ExternalLink,
};

const tileClass = 'flex h-11 max-w-56 items-center gap-2 rounded-full border border-line bg-surface px-4 text-sm font-medium';

function Tile({ icon }: { icon: HomeIcon }) {
  const { data: scripts } = useQuery(scriptsQuery);
  const run = useRunScript();
  const action = actionOf(icon);
  const Icon = icons[action.kind];
  const add = useMutation({
    mutationFn: (addToQueue: () => Promise<unknown>) => addToQueue(),
    onSuccess: () => showToast(t.collection.queued),
  });
  function onClick(): void {
    if (action.kind === 'queue') add.mutate(action.add);
    if (action.kind !== 'script') return;
    // The inputs saved with a shortcut can be outdated, and are cut apart at commas.
    const script = scripts?.find(({ name }) => name === action.script);
    run(action.script, script?.inputs ?? action.arguments);
  }
  const content = (
    <>
      <Icon size={16} className="shrink-0 text-accent" aria-hidden />
      <span className="truncate">{icon.name}</span>
    </>
  );
  if (action.kind === 'link' || action.kind === 'classic') {
    const title = action.kind === 'classic' ? t.shortcuts.classicOnly : undefined;
    return (
      <a
        href={action.kind === 'link' ? action.href : '/'}
        target="_blank"
        rel="noreferrer"
        title={title}
        className={tileClass}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      disabled={add.isPending}
      onClick={onClick}
      className={tileClass}
    >
      {content}
    </button>
  );
}

/** Shortcuts from myMPD's home screen. */
export function Shortcuts() {
  const client = useQueryClient();
  const { data = [] } = useQuery(homeIconsQuery);
  const [editing, setEditing] = useState(false);
  // Moving a tile rebuilds its buttons, which would leave keyboard users at the top of the page.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [data]);
  const change = useMutation({
    mutationFn: async ({ icon, from, to }: { icon: HomeIcon; from: number; to: number | null; focus: string }) => {
      await checkPosition(icon, from);
      await (to === null ? call('HOME_ICON_RM', { pos: from }) : call('HOME_ICON_MOVE', { from, to }));
    },
    onSuccess: (_result, { focus }) => {
      focusNext.current = focus;
    },
    onSettled: () => client.invalidateQueries({ queryKey: homeIconsQuery.queryKey }),
  });
  // Widgets need a different kind of tile. Positions must still count them.
  const tiles = data
    .map((icon, position) => ({ icon, position, id: `shortcut-${position}` }))
    // Very old icons have no type.
    .filter(({ icon }) => !icon.type?.startsWith('widget'));
  if (tiles.length === 0) return null;
  // One change at a time, since each one shifts the positions of the others.
  const move = (icon: HomeIcon, from: number, to: number | null, focus: string) => {
    if (!change.isPending) change.mutate({ icon, from, to, focus });
  };
  return (
    <section aria-label={t.shortcuts.title} className="px-4 pb-4 md:px-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted">{t.shortcuts.title}</h2>
        <button
          type="button"
          id="shortcuts-edit"
          aria-label={editing ? undefined : t.shortcuts.edit}
          onClick={() => setEditing(!editing)}
          className="h-9 px-2 text-sm text-muted hover:text-ink"
        >
          {editing ? t.shortcuts.done : t.common.edit}
        </button>
      </div>
      <ul className="flex flex-wrap gap-2">
        {tiles.map(({ icon, position, id }, index) => {
          const previous = tiles[index - 1];
          const next = tiles[index + 1];
          return (
            <li key={`${position} ${icon.name}`} className="flex max-w-full items-center">
              <Tile icon={icon} />
              {editing && (
                <>
                  <IconButton
                    id={`${id}-earlier`}
                    icon={ArrowLeft}
                    size={16}
                    label={t.shortcuts.earlier(icon.name)}
                    aria-disabled={!previous}
                    onClick={() => previous && move(icon, position, previous.position, `${previous.id}-earlier`)}
                    className="aria-disabled:opacity-40"
                  />
                  <IconButton
                    id={`${id}-later`}
                    icon={ArrowRight}
                    size={16}
                    label={t.shortcuts.later(icon.name)}
                    aria-disabled={!next}
                    onClick={() => next && move(icon, position, next.position + 1, `${next.id}-later`)}
                    className="aria-disabled:opacity-40"
                  />
                  <IconButton
                    icon={X}
                    size={16}
                    label={t.shortcuts.unpin(icon.name)}
                    onClick={() => move(icon, position, null, 'shortcuts-edit')}
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
