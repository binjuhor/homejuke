import { Dialog, fieldClass } from '../../components/dialog';
import { t } from '../../i18n';
import { collectAnswers, type ScriptField } from './script-fields';
import { closeScriptForm, useOpenForm } from './script-form-store';
import { useStartScript } from './use-run-script';

function Field({ field }: { field: ScriptField }) {
  const { name } = field;
  switch (field.type) {
    case 'hidden':
      return <input type="hidden" name={name} value={field.value} />;
    case 'checkbox':
      return (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" name={name} defaultChecked={field.checked} className="size-5 accent-accent" />
          {name}
        </label>
      );
    case 'select':
      return (
        <label className="block text-sm">
          {name}
          <select name={name} defaultValue={field.value || field.choices[0]?.value} className={fieldClass}>
            {field.choices.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      );
    case 'radio':
    case 'list':
      return (
        <fieldset className="text-sm">
          <legend className="mb-1">{name}</legend>
          {field.choices.map(({ value, label, detail }) => (
            <label key={value} className="flex min-h-11 items-center gap-3">
              <input
                type={field.type === 'radio' ? 'radio' : 'checkbox'}
                name={name}
                value={value}
                defaultChecked={field.type === 'radio' && value === field.value}
                className="size-5 shrink-0 accent-accent"
              />
              <span className="min-w-0 break-words">
                {label}
                {detail && <span className="block text-muted">{detail}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      );
    default:
      return (
        <label className="block text-sm">
          {name}
          <input type={field.type} name={name} defaultValue={field.value} autoComplete="off" className={fieldClass} />
        </label>
      );
  }
}

/** Asks for the inputs of a script, or for whatever a running script wants to know. */
export function ScriptForm() {
  const form = useOpenForm();
  const start = useStartScript();
  if (!form) return null;
  const { id, title, script, fields } = form;
  return (
    <Dialog
      key={id}
      title={title}
      confirmLabel={t.scripts.run}
      onClose={() => closeScriptForm(id)}
      onConfirm={(data) => start.mutate({ script, answers: collectAnswers(fields, data) })}
    >
      <div className="-mx-1 flex max-h-[60dvh] flex-col gap-4 overflow-y-auto px-1 pb-1">
        {fields.map((field, index) => (
          <Field key={index} field={field} />
        ))}
      </div>
    </Dialog>
  );
}
