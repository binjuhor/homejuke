import { useMutation } from '@tanstack/react-query';
import { call } from '../../api/client';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { parseArgument } from './script-fields';
import { openScriptForm } from './script-form-store';

/** Starts a script. Its result or next question arrives later as a live update. */
export function useStartScript() {
  return useMutation({
    mutationFn: ({ script, answers }: { script: string; answers: Record<string, string> }) =>
      call('SCRIPT_EXECUTE', { script, arguments: answers }),
    onMutate: ({ script }) => showToast(t.scripts.started(script)),
  });
}

/** Runs a script, asking for its inputs first if it has any. */
export function useRunScript(): (script: string, scriptArguments: string[]) => void {
  const start = useStartScript();
  return (script, scriptArguments) => {
    if (scriptArguments.length === 0) start.mutate({ script, answers: {} });
    else openScriptForm({ title: script, script, fields: scriptArguments.map(parseArgument) });
  };
}
