import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, ListMusic, type LucideIcon, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { useIsAdmin } from '../../api/account';
import type { HomeIcon } from '../../api/types';
import { showToast } from '../../components/toasts';
import { CLASSIC_URL } from '../../config';
import { t } from '../../i18n';
import { scriptsQuery } from '../scripts/scripts-query';
import { useRunScript } from '../scripts/use-run-script';
import { ArrangeButtons } from './arrange-buttons';
import { type Action, actionOf } from './home-icons';
import { useArrange } from './use-arrange';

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
        href={action.kind === 'link' ? action.href : CLASSIC_URL}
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

const labels = { earlier: t.shortcuts.earlier, later: t.shortcuts.later, remove: t.shortcuts.unpin };

/** Shortcuts from myMPD's home screen. */
export function Shortcuts() {
  const { entries, move } = useArrange('shortcut');
  const isAdmin = useIsAdmin();
  const [editing, setEditing] = useState(false);
  if (entries.length === 0) return null;
  return (
    <section aria-label={t.shortcuts.title} className="px-4 pb-4 md:px-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted">{t.shortcuts.title}</h2>
        {isAdmin && (
          <button
            type="button"
            id="shortcuts-edit"
            aria-label={editing ? undefined : t.shortcuts.edit}
            onClick={() => setEditing(!editing)}
            className="h-9 px-2 text-sm text-muted hover:text-ink"
          >
            {editing ? t.shortcuts.done : t.common.edit}
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2">
        {entries.map(({ icon, position }, index) => (
          <li key={`${position} ${icon.name}`} className="flex max-w-full items-center">
            <Tile icon={icon} />
            {editing && (
              <ArrangeButtons entries={entries} index={index} move={move} editId="shortcuts-edit" labels={labels} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
