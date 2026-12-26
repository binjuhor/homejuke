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
    return { type, name, choices, value: text(defaultValue) };
  }
  if (type === 'checkbox') return { type, name, checked: text(value) === 'true' };
  return { type: isInput(type) ? type : 'text', name, value: text(value) };
}

/** Answers in the form scripts expect: only strings, with several choices joined by ";;". */
export function collectAnswers(fields: ScriptField[], form: FormData): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const { name, type } of fields) {
    const values = form.getAll(name).map(String);
    if (type === 'checkbox') answers[name] = String(values.length > 0);
    else if (type === 'list') answers[name] = values.join(';;');
    else if (values.length > 0) answers[name] = values.at(-1)!;
  }
  return answers;
}
