import { queryOptions, useQuery } from '@tanstack/react-query';
import { ExternalLink, Pencil, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { ApiError, goToLogin } from '../../api/client';
import type { HomeIcon } from '../../api/types';
import { IconButton } from '../../components/icon-button';
import { QueryStatus } from '../../components/query-status';
import { PARTITION } from '../../config';
import { t } from '../../i18n';
import { ArrangeButtons } from './arrange-buttons';
import { type HomeEntry, useArrange } from './use-arrange';
import { WidgetContent } from './widget-content';
import { WidgetForm } from './widget-form';

/** Each load runs the script on the server for every open browser. */
const MIN_REFRESH_SECONDS = 10;
const TIMEOUT_MS = 30_000;

// Columns and rows of the size, such as "2x1". Phones have one column.
const WIDTHS: Record<string, string> = { 1: 'sm:col-span-1', 2: 'sm:col-span-2', 3: 'sm:col-span-3' };
const HEIGHTS: Record<string, string> = { 1: 'h-28', 2: 'h-60', 3: 'h-92' };

const widgetQuery = ({ script = '', arguments: answers = {}, refresh = 0 }: HomeIcon) =>
  queryOptions({
    queryKey: ['widget', script, answers],
    queryFn: async () => {
      const query = Object.entries(answers).map((pair) => pair.map(encodeURIComponent).join('='));
      const response = await fetch(`/script/${PARTITION}/${encodeURIComponent(script)}?${query.join('&')}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch(() => null);
      if (response?.status === 401) goToLogin();
      // A script that isn't made for widgets doesn't send a proper reply at all.
      if (!response?.ok) throw new ApiError(t.widgets.failed);
      return response.text();
    },
    refetchInterval: refresh > 0 ? Math.max(refresh, MIN_REFRESH_SECONDS) * 1000 : false,
    staleTime: 60_000,
  });

function ScriptOutput({ icon }: { icon: HomeIcon }) {
  const output = useQuery(widgetQuery(icon));
  return (
    <>
      <IconButton
        icon={RefreshCw}
        size={14}
        label={t.widgets.reload(icon.name)}
        disabled={output.isFetching}
        onClick={() => void output.refetch()}
        className="absolute top-0 right-0"
      />
      {output.data === undefined ? (
        <QueryStatus query={output} isEmpty={false} />
      ) : (
        <WidgetContent html={output.data} />
      )}
    </>
  );
}

/** Pages of other sites aren't embedded, since that would need a much looser security policy. */
function WebPage({ uri = '' }: HomeIcon) {
  if (!/^https?:\/\//i.test(uri)) return null;
  return (
    <a
      href={uri}
      target="_blank"
      rel="noreferrer"
      className="flex min-h-11 items-center gap-2 px-3 text-sm text-accent underline"
    >
      <ExternalLink size={16} aria-hidden /> {t.widgets.openPage}
    </a>
  );
}

const labels = { earlier: t.widgets.earlier, later: t.widgets.later, remove: t.widgets.remove };

/** Widgets from myMPD's home screen. */
export function Widgets() {
  const { entries, move } = useArrange('widget');
  const isAdmin = useIsAdmin();
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<HomeEntry | 'new' | null>(null);
  if (entries.length === 0) return null;
  return (
    <section aria-label={t.widgets.title} className="px-4 py-4 md:px-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted">{t.widgets.title}</h2>
        <div className="flex">
          {editing && <IconButton icon={Plus} size={18} label={t.widgets.add} onClick={() => setOpen('new')} />}
          {isAdmin && (
            <button
              type="button"
              id="widgets-edit"
              aria-label={editing ? undefined : t.widgets.editAll}
              onClick={() => setEditing(!editing)}
              className="h-9 max-md:h-11 px-2 text-sm text-muted hover:text-ink"
            >
              {editing ? t.shortcuts.done : t.common.edit}
            </button>
          )}
        </div>
      </div>
      <ul className="grid items-start gap-3 sm:grid-cols-3">
        {entries.map((entry, index) => {
          const { icon, position } = entry;
          const [width = '', height = ''] = (icon.size ?? '').split('x');
          const isPage = icon.type === 'widget_iframe';
          return (
            <li
              key={`${position} ${icon.name}`}
              className={`relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-line ${WIDTHS[width] ?? ''} ${
                isPage ? '' : (HEIGHTS[height] ?? 'h-60')
              }`}
            >
              <h3 className="truncate bg-surface py-2 pr-10 pl-3 text-sm font-medium">{icon.name}</h3>
              {editing && (
                <div className="flex border-b border-line">
                  <ArrangeButtons entries={entries} index={index} move={move} editId="widgets-edit" labels={labels} />
                  {!isPage && (
                    <IconButton
                      icon={Pencil}
                      size={16}
                      label={t.widgets.changeSettings(icon.name)}
                      onClick={() => setOpen(entry)}
                    />
                  )}
                </div>
              )}
              <div className="min-h-0 flex-1 overflow-auto">
                {isPage ? <WebPage {...icon} /> : <ScriptOutput icon={icon} />}
              </div>
            </li>
          );
        })}
      </ul>
      {open && <WidgetForm entry={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </section>
  );
}
