import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { ApiError, call } from '../../api/client';
import type { Timer } from '../../api/types';
import { ConfirmDelete } from '../../components/confirm-delete';
import { IconButton } from '../../components/icon-button';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { AddButton } from '../scripts/add-button';
import { describeAction, describeSchedule } from './timer';
import { TimerForm } from './timer-form';

const loadTimers = async () => (await call('TIMER_LIST', { offset: 0, limit: 100 })).data;

const timersQuery = queryOptions({
  queryKey: ['timers'],
  queryFn: loadTimers,
  // myMPD sends no event when a timer changes, or turns itself off after running once.
  refetchInterval: 30_000,
  refetchOnWindowFocus: true,
});

export function Timers() {
  const client = useQueryClient();
  const timers = useQuery(timersQuery);
  const [editing, setEditing] = useState<Timer | 'new' | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: timersQuery.queryKey });
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async ({ from, to }: { from: Timer | null; to: Timer }) => {
      if (from) {
        // Saving would bring back a deleted timer, or restart one that has just run its only time.
        const current = (await loadTimers()).find(({ timerid }) => timerid === from.timerid);
        if (!current) throw new ApiError(t.timers.missing);
        if (JSON.stringify(current) !== JSON.stringify(from)) throw new ApiError(t.timers.changed);
      }
      await call('TIMER_SAVE', to);
    },
    onSettled: refresh,
  });
  const toggle = useMutation({
    mutationFn: async ({ timerid, enabled }: Timer) => {
      const current = (await loadTimers()).find((timer) => timer.timerid === timerid);
      if (!current) throw new ApiError(t.timers.missing);
      // TIMER_TOGGLE only changes the flag: a timer that was saved as off would never run.
      await call('TIMER_SAVE', { ...current, enabled: !enabled });
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    meta: { shownInPlace: true },
    mutationFn: (timerid: number) => call('TIMER_RM', { timerid }),
    onSettled: refresh,
  });
  const edited = editing === 'new' ? null : editing;
  return (
    <>
      <p className="mb-4 px-2 text-sm text-muted">{t.timers.hint}</p>
      <AddButton icon={Plus} onClick={() => setEditing('new')}>
        {t.timers.add}
      </AddButton>
      <QueryStatus query={timers} isEmpty={timers.data?.length === 0} emptyText={t.timers.none} />
      <ul>
        {timers.data?.map((timer) => (
          <li key={timer.timerid} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface">
            <input
              type="checkbox"
              role="switch"
              aria-label={t.timers.enable(timer.name)}
              checked={timer.enabled}
              disabled={toggle.isPending}
              onChange={() => toggle.mutate(timer)}
              className="mx-2 size-5 shrink-0 accent-accent"
            />
            <div className={`min-w-0 flex-1 text-sm ${timer.enabled ? '' : 'opacity-60'}`}>
              <p className="truncate font-medium">{timer.name}</p>
              <p className="text-muted">
                {describeSchedule(timer)} · {describeAction(timer)}
              </p>
            </div>
            <IconButton icon={Pencil} size={18} label={t.timers.edit(timer.name)} onClick={() => setEditing(timer)} />
            <ConfirmDelete
              label={t.timers.remove(timer.name)}
              question={t.timers.removeQuestion(timer.name)}
              detail={t.common.cannotUndo}
              onDelete={() => remove.mutateAsync(timer.timerid)}
            />
          </li>
        ))}
      </ul>
      {editing && (
        <TimerForm
          timer={edited}
          onSave={(to) => save.mutateAsync({ from: edited, to })}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
