import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { collectAnswers, parseArgument, withAnswers } from './script-fields';
import { ScriptInput } from './script-input';
import { scriptsQuery } from './scripts-query';

const PREFIX = 'answer ';

/** Names for a list of scripts. Keeps the one in use, even if it was deleted. */
export function useScriptNames(current: string): string[] {
  const names = useQuery(scriptsQuery).data?.map(({ name }) => name) ?? [];
  return current && !names.includes(current) ? [current, ...names] : names;
}

/** The inputs of a script that will run later, such as from a timer, filled with earlier answers. */
export function useScriptAnswers(
  script: string,
  saved: { script: string; arguments: Record<string, string> },
): { inputs: ReactNode; answersFrom: (form: FormData) => Record<string, string> } {
  const known = useQuery(scriptsQuery).data?.find(({ name }) => name === script);
  const answers = script === saved.script ? saved.arguments : {};
  const fields = withAnswers((known?.inputs ?? []).map(parseArgument), answers);
  return {
    inputs: fields.map((field, index) => (
      <ScriptInput key={`${script} ${index}`} field={field} prefix={PREFIX} />
    )),
    answersFrom: (form) => {
      // Without the script, its inputs are unknown and the earlier answers must not get lost.
      if (!known) return answers;
      const collected = collectAnswers(fields, form, PREFIX);
      // myMPD saves a trigger with other names, but silently drops it at its next start.
      const refused = Object.keys(collected).find((name) => !/^[A-Za-z0-9_-]+$/.test(name));
      if (refused !== undefined) throw new Error(t.scripts.inputName(refused));
      return collected;
    },
  };
}
