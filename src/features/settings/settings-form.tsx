import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import type { SettingValues } from '../../api/types';
import { fieldClass } from '../../components/dialog';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { changedValues, removalOf, type SettingField } from './setting-fields';

function SettingInput({ field, value }: { field: SettingField; value: string | number | boolean | undefined }) {
  const { name, label, hint } = field;
  const hintId = hint ? `${name}-hint` : undefined;
  const hintText = hint && (
    <span id={hintId} className="mt-1 block text-muted">
      {hint}
    </span>
  );
  if (field.kind === 'switch') {
    return (
      <div className="text-sm">
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            role="switch"
            name={name}
            defaultChecked={value === true}
            aria-describedby={hintId}
            className="size-5 shrink-0 accent-accent"
          />
          {label}
        </label>
        {hintText}
      </div>
    );
  }
  return (
    <div className="text-sm">
      <label className="block">
        {label}
        {field.kind === 'select' ? (
          <select name={name} defaultValue={String(value ?? '')} aria-describedby={hintId} className={fieldClass}>
            {field.choices.map(([choice, text]) => (
              <option key={choice} value={choice}>
                {text}
              </option>
            ))}
          </select>
        ) : (
          <input
            name={name}
            type={field.kind}
            autoComplete={field.kind === 'password' ? 'new-password' : 'off'}
            // The server never tells what the password is.
            defaultValue={field.kind === 'password' ? '' : String(value ?? '')}
            required={field.kind === 'number'}
            min={field.kind === 'number' ? field.min : undefined}
            max={field.kind === 'number' ? field.max : undefined}
            // Values set elsewhere can be more exact than the steps here.
            step={field.kind === 'number' && field.decimal ? 'any' : undefined}
            aria-describedby={hintId}
            className={fieldClass}
          />
        )}
      </label>
      {hintText}
      {field.kind === 'password' && (
        <label className="mt-2 flex min-h-11 items-center gap-3">
          <input type="checkbox" name={removalOf(name)} className="size-5 shrink-0 accent-accent" />
          {t.settings.server.removePassword}
        </label>
      )}
    </div>
  );
}

interface Props {
  title: string;
  fields: SettingField[];
  values: SettingValues;
  save: (changes: SettingValues) => Promise<unknown>;
  children?: ReactNode;
}

/** A group of settings with its own save button. Only sends what was changed here. */
export function SettingsForm({ title, fields, values, save, children }: Props) {
  const client = useQueryClient();
  // What the inputs started from. Later changes on another device must not look like changes made here.
  const [start, setStart] = useState(values);
  const saving = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (changes: SettingValues) => {
      if (Object.keys(changes).length > 0) await save(changes);
    },
    onSuccess: (_result, changes) => {
      setStart({ ...start, ...changes });
      showToast(t.settings.saved);
      for (const key of ['settings', 'options', 'server-info', 'jukebox']) void client.invalidateQueries({ queryKey: [key] });
    },
  });
  return (
    <form
      aria-label={title}
      className="mb-6 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving.isPending) saving.mutate(changedValues(fields, new FormData(event.currentTarget), start));
      }}
    >
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {fields.map((field) => (
          <SettingInput key={field.name} field={field} value={start[field.name]} />
        ))}
      </div>
      {saving.error && (
        <p role="alert" className="mt-4 text-sm break-words text-accent">
          {saving.error.message}
        </p>
      )}
      <button
        // A disabled button would lose the keyboard focus.
        aria-disabled={saving.isPending}
        className="mt-5 h-10 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent aria-disabled:opacity-50"
      >
        {t.common.save}
      </button>
    </form>
  );
}
