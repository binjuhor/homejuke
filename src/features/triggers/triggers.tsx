import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { ApiError, call } from '../../api/client';
import { serverInfoQuery } from '../../api/queries';
import type { Trigger } from '../../api/types';
import { ConfirmDelete } from '../../components/confirm-delete';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { QueryStatus } from '../../components/query-status';
import { PARTITION } from '../../config';
import { t } from '../../i18n';
import { AddButton } from '../scripts/add-button';
import { useScriptAnswers, useScriptNames } from '../scripts/script-choice';

const loadTriggers = async () => (await call('TRIGGER_LIST', { offset: 0, limit: 100 })).data;

const triggersQuery = queryOptions({
  queryKey: ['triggers'],
  queryFn: loadTriggers,
  // myMPD sends no event when a trigger changes.
  refetchOnWindowFocus: true,
});

/** The id is only a position, which may belong to another trigger by now. */
async function checkUnchanged(trigger: Trigger): Promise<void> {
  const current = (await loadTriggers()).find(({ id }) => id === trigger.id);
  if (JSON.stringify(current) !== JSON.stringify(trigger)) throw new ApiError(t.triggers.changed);
}

const describeEvent = (name: string) =>
  Object.hasOwn(t.triggers.events, name) ? t.triggers.events[name as keyof typeof t.triggers.events] : name;

interface FormProps {
  trigger: Trigger | null;
  onSave: (trigger: Trigger) => Promise<unknown>;
  onClose: () => void;
}

function TriggerForm({ trigger, onSave, onClose }: FormProps) {
  const events = Object.entries(useQuery(serverInfoQuery).data?.triggerEvents ?? {});
  const names = useScriptNames(trigger?.script ?? '');
  const [chosen, setScript] = useState(trigger?.script ?? '');
  const script = chosen || (names[0] ?? '');
  const { inputs, answersFrom } = useScriptAnswers(script, {
    script: trigger?.script ?? '',
    arguments: trigger?.arguments ?? {},
  });
  return (
    <Dialog
      title={trigger ? t.triggers.edit(trigger.name) : t.triggers.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={(form) =>
        onSave({
          id: trigger?.id ?? -1,
          name: String(form.get('name')).trim(),
          event: Number(form.get('event')),
          // Triggers made in classic myMPD can apply to all players.
          partition: trigger?.partition ?? PARTITION,
          script,
          arguments: answersFrom(form),
        })
      }
    >
      <label className="block text-sm">
        {t.common.name}
        <input
          name="name"
          required
          pattern=".*\S.*"
          maxLength={200}
          autoComplete="off"
          defaultValue={trigger?.name}
          className={fieldClass}
        />
      </label>
      <label className="block text-sm">
        {t.triggers.event}
        <select key={events.length} name="event" required defaultValue={trigger?.event} className={fieldClass}>
          {events.map(([name, value]) => (
            <option key={name} value={value}>
              {describeEvent(name)}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        {t.triggers.script}
        <select required value={script} onChange={(event) => setScript(event.target.value)} className={fieldClass}>
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      {inputs}
    </Dialog>
  );
}

export function Triggers() {
  const client = useQueryClient();
  const triggers = useQuery(triggersQuery);
  const events = Object.entries(useQuery(serverInfoQuery).data?.triggerEvents ?? {});
  const [editing, setEditing] = useState<Trigger | 'new' | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: triggersQuery.queryKey });
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async ({ from, to }: { from: Trigger | null; to: Trigger }) => {
      if (from) await checkUnchanged(from);
      await call('TRIGGER_SAVE', to);
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (trigger: Trigger) => {
      await checkUnchanged(trigger);
      await call('TRIGGER_RM', { id: trigger.id });
    },
    onSettled: refresh,
  });
  const edited = editing === 'new' ? null : editing;
  return (
    <>
      <p className="mb-4 px-2 text-sm text-muted">{t.triggers.hint}</p>
      <AddButton icon={Plus} onClick={() => setEditing('new')}>
        {t.triggers.add}
      </AddButton>
      <QueryStatus query={triggers} isEmpty={triggers.data?.length === 0} emptyText={t.triggers.none} />
      <ul>
        {triggers.data?.map((trigger) => {
          const event = events.find(([, value]) => value === trigger.event)?.[0];
          return (
            <li key={trigger.id} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium">{trigger.name}</p>
                <p className="text-muted">
                  {event && `${describeEvent(event)} · `}
                  {t.timers.runs(trigger.script)}
                </p>
              </div>
              <IconButton
                icon={Pencil}
                size={18}
                label={t.triggers.edit(trigger.name)}
                onClick={() => setEditing(trigger)}
              />
              <ConfirmDelete
                label={t.triggers.remove(trigger.name)}
                question={t.triggers.removeQuestion(trigger.name)}
                detail={t.common.cannotUndo}
                onDelete={() => remove.mutateAsync(trigger)}
              />
            </li>
          );
        })}
      </ul>
      {editing && (
        <TriggerForm
          trigger={edited}
          onSave={(to) => save.mutateAsync({ from: edited, to })}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
