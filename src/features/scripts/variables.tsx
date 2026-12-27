import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { call } from '../../api/client';
import { loadAll, PAGE_SIZE } from '../../api/pages';
import type { ScriptVariable } from '../../api/types';
import { ConfirmDelete } from '../../components/confirm-delete';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { AddButton } from './add-button';

const variablesQuery = queryOptions({
  queryKey: ['script-variables'],
  queryFn: () => loadAll((offset) => call('SCRIPT_VAR_LIST', { offset, limit: PAGE_SIZE })),
});

function VariableForm({ variable, onClose }: { variable: ScriptVariable | null; onClose: () => void }) {
  const client = useQueryClient();
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: (changed: ScriptVariable) => call('SCRIPT_VAR_SET', changed),
    onSettled: () => client.invalidateQueries({ queryKey: variablesQuery.queryKey }),
  });
  return (
    <Dialog
      title={variable ? t.variables.edit(variable.key) : t.variables.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={(form) =>
        save.mutateAsync({ key: variable?.key ?? String(form.get('key')).trim(), value: String(form.get('value')) })
      }
    >
      {!variable && (
        <label className="block text-sm">
          {t.common.name}
          <input name="key" required pattern=".*\S.*" autoComplete="off" className={fieldClass} />
        </label>
      )}
      <label className="block text-sm">
        {t.variables.value}
        <input name="value" required defaultValue={variable?.value} autoComplete="off" className={fieldClass} />
      </label>
    </Dialog>
  );
}

/** Values that scripts keep between runs, such as settings and API keys. */
export function Variables() {
  const client = useQueryClient();
  const variables = useQuery(variablesQuery);
  const [editing, setEditing] = useState<ScriptVariable | 'new' | null>(null);
  const remove = useMutation({
    meta: { shownInPlace: true },
    mutationFn: (key: string) => call('SCRIPT_VAR_DELETE', { key }),
    onSettled: () => client.invalidateQueries({ queryKey: variablesQuery.queryKey }),
  });
  return (
    <>
      <p className="mb-4 px-2 text-sm text-muted">{t.variables.hint}</p>
      <AddButton icon={Plus} onClick={() => setEditing('new')}>
        {t.variables.add}
      </AddButton>
      <QueryStatus query={variables} isEmpty={variables.data?.length === 0} emptyText={t.variables.none} />
      <ul>
        {variables.data?.map((variable) => (
          <li key={variable.key} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface">
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-medium">{variable.key}</p>
              <p className="truncate text-muted">{variable.value}</p>
            </div>
            <IconButton
              icon={Pencil}
              size={18}
              label={t.variables.edit(variable.key)}
              onClick={() => setEditing(variable)}
            />
            <ConfirmDelete
              label={t.variables.remove(variable.key)}
              question={t.variables.removeQuestion(variable.key)}
              detail={t.variables.removeDetail}
              onDelete={() => remove.mutateAsync(variable.key)}
            />
          </li>
        ))}
      </ul>
      {editing && <VariableForm variable={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
