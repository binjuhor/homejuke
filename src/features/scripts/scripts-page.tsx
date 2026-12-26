import { useQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { PinButton } from '../home/pin-button';
import { parseArgument } from './script-fields';
import { scriptsQuery } from './scripts-query';
import { useRunScript } from './use-run-script';

export function ScriptsPage() {
  const scripts = useQuery(scriptsQuery);
  const run = useRunScript();
  return (
    <>
      <h1 className="px-2 text-2xl font-bold">{t.scripts.title}</h1>
      <p className="mt-1 mb-4 px-2 text-sm text-muted">{t.scripts.hint}</p>
      <QueryStatus query={scripts} isEmpty={scripts.data?.length === 0} emptyText={t.scripts.none} />
      <ul>
        {scripts.data?.map(({ name, inputs: declared }) => {
          const inputs = declared.map(parseArgument).filter((field) => field.type !== 'hidden');
          return (
            <li key={name} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium">{name}</p>
                {inputs.length > 0 && (
                  <p className="truncate text-muted">{t.scripts.inputs(inputs.map((field) => field.name))}</p>
                )}
              </div>
              <PinButton
                name={name}
                cmd="execScriptFromOptions"
                options={[name, declared.join(',')]}
              />
              <button
                type="button"
                aria-label={t.scripts.runScript(name)}
                onClick={() => run(name, declared)}
                className="flex h-10 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-sm font-semibold text-on-accent"
              >
                <Play size={16} fill="currentColor" aria-hidden /> {t.scripts.run}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
