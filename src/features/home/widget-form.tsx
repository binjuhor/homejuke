import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { call } from '../../api/client';
import { Dialog, fieldClass } from '../../components/dialog';
import { t } from '../../i18n';
import { useScriptAnswers, useScriptNames } from '../scripts/script-choice';
import { checkPosition, homeIconsQuery } from './home-icons';
import type { HomeEntry } from './use-arrange';

const SIZES = ['1x1', '1x2', '1x3', '2x1', '2x2', '2x3', '3x1', '3x2', '3x3'];

/** Adds a widget, or changes an existing one. */
export function WidgetForm({ entry, onClose }: { entry?: HomeEntry; onClose: () => void }) {
  const client = useQueryClient();
  const saved = { script: entry?.icon.script ?? '', arguments: entry?.icon.arguments ?? {} };
  const names = useScriptNames(saved.script);
  const [chosen, setScript] = useState(saved.script);
  const script = chosen || (names[0] ?? '');
  const { inputs, answersFrom } = useScriptAnswers(script, saved);
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (form: FormData) => {
      if (entry) await checkPosition(entry.icon, entry.position);
      await call('HOME_WIDGET_SCRIPT_SAVE', {
        replace: entry !== undefined,
        oldpos: entry?.position ?? 0,
        name: String(form.get('name')).trim(),
        size: String(form.get('size')),
        refresh: Number(form.get('refresh')),
        script,
        arguments: answersFrom(form),
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: homeIconsQuery.queryKey }),
  });
  return (
    <Dialog
      title={entry ? t.widgets.changeSettings(entry.icon.name) : t.widgets.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={(form) => save.mutateAsync(form)}
    >
      <p className="text-sm text-muted">{t.widgets.addHint}</p>
      <label className="block text-sm">
        {t.common.name}
        <input
          name="name"
          required
          pattern=".*\S.*"
          maxLength={200}
          autoComplete="off"
          defaultValue={entry?.icon.name}
          className={fieldClass}
        />
      </label>
      <label className="block text-sm">
        {t.triggers.script}
        <select required value={script} onChange={(event) => setScript(event.target.value)} className={fieldClass}>
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        {t.widgets.size}
        <select name="size" defaultValue={entry?.icon.size ?? '2x2'} className={fieldClass}>
          {SIZES.map((size) => (
            <option key={size} value={size}>
              {size.replace('x', ' × ')}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        {t.widgets.refresh}
        <input
          type="number"
          name="refresh"
          required
          min={0}
          max={360}
          defaultValue={entry?.icon.refresh ?? 0}
          aria-describedby="widget-refresh-hint"
          className={fieldClass}
        />
        <span id="widget-refresh-hint" className="text-muted">
          {t.widgets.refreshHint}
        </span>
      </label>
      {inputs}
    </Dialog>
  );
}
