import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { call } from '../../api/client';
import type { Output } from '../../api/types';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';

const text = t.settings.outputs;

const outputsQuery = queryOptions({
  queryKey: ['outputs'],
  queryFn: async () => (await call('PLAYER_OUTPUT_LIST', { offset: 0, limit: 100 })).data,
});

function OutputDialog({ output, onClose }: { output: Output; onClose: () => void }) {
  const details = useQuery({
    queryKey: ['output', output.name],
    queryFn: () => call('PLAYER_OUTPUT_GET', { outputName: output.name }),
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: (attributes: Record<string, string>) =>
      call('PLAYER_OUTPUT_ATTRIBUTES_SET', { outputId: output.id, attributes }),
  });
  const names = Object.keys(details.data?.attributes ?? {});
  return (
    <Dialog
      title={text.edit(output.name)}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={(form) => {
        const changed = names
          .map((name) => [name, String(form.get(name)).trim()] as const)
          .filter(([name, value]) => value !== details.data?.attributes[name]);
        if (changed.length > 0) return save.mutateAsync(Object.fromEntries(changed));
      }}
    >
      <p className="text-sm text-muted">{text.type(output.plugin)}</p>
      {!details.data ? (
        <QueryStatus query={details} isEmpty={false} />
      ) : names.length === 0 ? (
        <p className="text-sm">{text.noAttributes}</p>
      ) : (
        names.map((name) => (
          <label key={name} className="block text-sm">
            {name}
            <input
              name={name}
              defaultValue={details.data.attributes[name]}
              autoComplete="off"
              className={fieldClass}
            />
          </label>
        ))
      )}
    </Dialog>
  );
}

/** Where the sound comes out. */
export function Outputs() {
  const client = useQueryClient();
  const isAdmin = useIsAdmin();
  const outputs = useQuery(outputsQuery);
  const [editing, setEditing] = useState<Output | null>(null);
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: Output) => call('PLAYER_OUTPUT_TOGGLE', { outputId: id, enabled: !enabled }),
    onSettled: () => client.invalidateQueries({ queryKey: outputsQuery.queryKey }),
  });
  return (
    <>
      <p className="mb-4 text-sm text-muted">{text.hint}</p>
      <QueryStatus query={outputs} isEmpty={outputs.data?.length === 0} />
      <ul>
        {outputs.data?.map((output) => (
          <li key={output.id} className="flex min-h-14 items-center gap-2 rounded-lg px-2 hover:bg-surface">
            <label className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-sm font-medium">
              <input
                type="checkbox"
                role="switch"
                checked={output.enabled}
                disabled={toggle.isPending}
                onChange={() => toggle.mutate(output)}
                className="size-5 shrink-0 accent-accent"
              />
              <span className="truncate">{output.name}</span>
            </label>
            {isAdmin && (
              <IconButton
                icon={SlidersHorizontal}
                size={18}
                label={text.edit(output.name)}
                onClick={() => setEditing(output)}
              />
            )}
          </li>
        ))}
      </ul>
      {editing && <OutputDialog output={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
