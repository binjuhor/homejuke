import { fieldClass } from '../../components/dialog';
import { isChosen, type ScriptField } from './script-fields';

interface Props {
  field: ScriptField;
  /** Keeps the names of script inputs apart from other fields in the same form. */
  prefix?: string;
}

/** One input of a script. */
export function ScriptInput({ field, prefix = '' }: Props) {
  const label = field.name;
  const name = prefix + label;
  switch (field.type) {
    case 'hidden':
      return <input type="hidden" name={name} value={field.value} />;
    case 'checkbox':
      return (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" name={name} defaultChecked={field.checked} className="size-5 accent-accent" />
          {label}
        </label>
      );
    case 'select':
      return (
        <label className="block text-sm">
          {label}
          <select name={name} defaultValue={field.value || field.choices[0]?.value} className={fieldClass}>
            {field.choices.map(({ value, label: text }) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      );
    case 'radio':
    case 'list':
      return (
        <fieldset className="text-sm">
          <legend className="mb-1">{label}</legend>
          {field.choices.map(({ value, label: text, detail }) => (
            <label key={value} className="flex min-h-11 items-center gap-3">
              <input
                type={field.type === 'radio' ? 'radio' : 'checkbox'}
                name={name}
                value={value}
                defaultChecked={isChosen(field, value)}
                className="size-5 shrink-0 accent-accent"
              />
              <span className="min-w-0 break-words">
                {text}
                {detail && <span className="block text-muted">{detail}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      );
    default:
      return (
        <label className="block text-sm">
          {label}
          <input type={field.type} name={name} defaultValue={field.value} autoComplete="off" className={fieldClass} />
        </label>
      );
  }
}
