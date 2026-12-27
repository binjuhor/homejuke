import type { SettingValues } from '../../api/types';

interface Base {
  /** myMPD's own name for the setting. */
  name: string;
  label: string;
  hint?: string;
}

export type SettingField = Base &
  (
    | { kind: 'switch' }
    | { kind: 'text' }
    /** Left empty, it stays as it is. */
    | { kind: 'password' }
    | { kind: 'number'; min: number; max: number; decimal?: boolean }
    /** Values and their names. */
    | { kind: 'select'; choices: (readonly [string, string])[] }
  );

/** Name of the checkbox that removes a password, since an empty field keeps it. */
export const removalOf = (name: string) => `${name}-remove`;

/** The settings that differ from what the form started with. Everything else must stay out of a save. */
export function changedValues(fields: SettingField[], form: FormData, start: SettingValues): SettingValues {
  const changes: SettingValues = {};
  for (const { name, kind } of fields) {
    const entered = form.get(name);
    const text = typeof entered === 'string' ? entered.trim() : '';
    if (kind === 'password') {
      if (form.has(removalOf(name))) changes[name] = '';
      else if (text) changes[name] = text;
      continue;
    }
    const value = kind === 'switch' ? entered !== null : kind === 'number' ? Number(text) : text;
    if (value !== (start[name] ?? (kind === 'switch' ? false : ''))) changes[name] = value;
  }
  return changes;
}
