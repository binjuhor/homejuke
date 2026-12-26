import { useSyncExternalStore } from 'react';
import { type DialogField, parseDialogField, type ScriptField } from './script-fields';

export interface OpenForm {
  id: number;
  title: string;
  /** The script that receives the answers. */
  script: string;
  fields: ScriptField[];
}

/** Sent by a running script. `callback` names the script to run with the answers. */
export interface ScriptQuestion {
  message: string;
  callback: string;
  data: DialogField[];
}

let forms: OpenForm[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function update(next: OpenForm[]): void {
  forms = next;
  listeners.forEach((listener) => listener());
}

/** Forms wait for each other, so a script's question never replaces one being filled in. */
export function openScriptForm(form: Omit<OpenForm, 'id'>): void {
  update([...forms, { ...form, id: nextId++ }]);
}

export function askScriptQuestion({ message, callback, data }: ScriptQuestion): void {
  const fields = Array.isArray(data) ? data.map(parseDialogField) : [];
  openScriptForm({ title: message, script: callback, fields });
}

export function closeScriptForm(id: number): void {
  update(forms.filter((form) => form.id !== id));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOpenForm(): OpenForm | undefined {
  return useSyncExternalStore(subscribe, () => forms[0]);
}
