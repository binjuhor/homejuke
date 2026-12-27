export interface Choice {
  value: string;
  label: string;
  detail?: string;
}

export type ScriptField =
  | { type: 'text' | 'password' | 'hidden'; name: string; value: string }
  | { type: 'checkbox'; name: string; checked: boolean }
  | { type: 'select' | 'radio' | 'list'; name: string; choices: Choice[]; value: string };

/** What a running script sends to ask for more input. */
export interface DialogField {
  name: string;
  type: string;
  value?: unknown;
  displayValue?: unknown;
  defaultValue?: unknown;
}

const isChoice = (type: string): type is 'select' | 'radio' | 'list' => ['select', 'radio', 'list'].includes(type);
const isInput = (type: string): type is 'password' | 'hidden' => type === 'password' || type === 'hidden';
const text = (value: unknown): string => (value === undefined || value === null ? '' : String(value));
/** Lua can't tell an empty list from an empty object. */
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Reads an input description from a script's metadata, such as "Room|select;Kitchen;Bath". */
export function parseArgument(argument: string): ScriptField {
  const [name = '', kind = 'text'] = argument.split('|');
  const [type = '', ...values] = kind.split(';');
  if (isChoice(type)) return { type, name, choices: values.map((value) => ({ value, label: value })), value: '' };
  if (type === 'checkbox') return { type, name, checked: false };
  return { type: isInput(type) ? type : 'text', name, value: '' };
}

export function parseDialogField({ name, type, value, displayValue, defaultValue }: DialogField): ScriptField {
  if (isChoice(type)) {
    const labels = list(displayValue);
    const choices = list(value).map((entry, index): Choice => {
      const label = labels[index];
      if (label && typeof label === 'object') {
        const { title, text: body, small } = label as Record<string, unknown>;
        const detail = [text(body), text(small)].filter(Boolean).join(' · ');
        return { value: text(entry), label: text(title) || text(entry), detail };
      }
      return { value: text(entry), label: text(label) || text(entry) };
    });
    // Like classic myMPD, which ignores the default value of lists.
    return { type, name, choices, value: type === 'list' ? '' : text(defaultValue) };
  }
  if (type === 'checkbox') return { type, name, checked: text(value) === 'true' };
  return { type: isInput(type) ? type : 'text', name, value: text(value) };
}

/** Fills in answers that were saved earlier. */
export function withAnswers(fields: ScriptField[], answers: Record<string, string>): ScriptField[] {
  return fields.map((field) => {
    const answer = answers[field.name];
    if (answer === undefined) return field;
    if (field.type === 'checkbox') return { ...field, checked: answer === 'true' };
    // Without an answer the script no longer offers, saving the form would quietly pick another one.
    const isGone =
      (field.type === 'select' || field.type === 'radio') && !field.choices.some(({ value }) => value === answer);
    return isGone
      ? { ...field, value: answer, choices: [{ value: answer, label: answer }, ...field.choices] }
      : { ...field, value: answer };
  });
}

/** Whether a choice is selected at first. Lists can have several, joined like their answers. */
export function isChosen({ type, value }: { type: string; value: string }, choice: string): boolean {
  return type === 'list' ? value.split(';;').includes(choice) : value === choice;
}

/** Answers in the form scripts expect: only strings, with several choices joined by ";;". */
export function collectAnswers(fields: ScriptField[], form: FormData, prefix = ''): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const { name, type } of fields) {
    const values = form.getAll(prefix + name).map(String);
    if (type === 'checkbox') answers[name] = String(values.length > 0);
    else if (type === 'list') answers[name] = values.join(';;');
    else if (values.length > 0) answers[name] = values.at(-1)!;
  }
  return answers;
}
