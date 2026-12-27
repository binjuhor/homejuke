import { Dialog } from '../../components/dialog';
import { t } from '../../i18n';
import { ScriptInput } from './script-input';
import { collectAnswers } from './script-fields';
import { closeScriptForm, useOpenForm } from './script-form-store';
import { useStartScript } from './use-run-script';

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
      onConfirm={(data) => {
        start.mutate({ script, answers: collectAnswers(fields, data) });
      }}
    >
      {fields.map((field, index) => (
        <ScriptInput key={index} field={field} />
      ))}
    </Dialog>
  );
}
