import { useQuery } from '@tanstack/react-query';
import { Download, LayoutGrid, Pencil, Play, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { PageTabs } from '../../components/page-tabs';
import { AdminOnly } from '../../components/admin-only';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { PageLink, pathTo } from '../../lib/router';
import { PinButton } from '../home/pin-button';
import { WidgetForm } from '../home/widget-form';
import { Timers } from '../timers/timers';
import { Triggers } from '../triggers/triggers';
import { AddButton } from './add-button';
import { parseArgument } from './script-fields';
import { scriptsQuery } from './scripts-query';
import { useRunScript } from './use-run-script';
import { Variables } from './variables';

const TABS = ['scripts', 'timers', 'triggers', 'variables'] as const;
type Tab = (typeof TABS)[number];

function ScriptList() {
  const scripts = useQuery(scriptsQuery);
  const run = useRunScript();
  const isAdmin = useIsAdmin();
  const [addingWidget, setAddingWidget] = useState(false);
  return (
    <>
      {isAdmin && (
        <>
          <p className="mb-4 px-2 text-sm text-muted">{t.scripts.hint}</p>
          <AddButton icon={Plus} href={pathTo('scripts', 'new')}>
            {t.scriptEditor.newScript}
          </AddButton>
          <AddButton icon={Download} href={pathTo('scripts', 'import')}>
            {t.scriptImport.import}
          </AddButton>
          <AddButton icon={LayoutGrid} onClick={() => setAddingWidget(true)}>
            {t.widgets.add}
          </AddButton>
        </>
      )}
      {addingWidget && <WidgetForm onClose={() => setAddingWidget(false)} />}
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
              <PinButton name={name} cmd="execScriptFromOptions" options={[name, declared.join(',')]} />
              {isAdmin && (
                <PageLink
                  href={pathTo('script', name)}
                  aria-label={t.scripts.editScript(name)}
                  title={t.scripts.editScript(name)}
                  className="grid size-10 shrink-0 place-items-center rounded-full hover:text-accent"
                >
                  <Pencil size={18} aria-hidden />
                </PageLink>
              )}
              <button
                type="button"
                aria-label={t.scripts.runScript(name)}
                onClick={() => run(name, declared)}
                className="flex h-10 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-sm font-semibold text-on-accent"
              >
                <Play size={16} fill="currentColor" aria-hidden /> <span className="max-sm:sr-only">{t.scripts.run}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const CONTENT: Record<Tab, () => ReactNode> = {
  scripts: ScriptList,
  timers: Timers,
  triggers: Triggers,
  variables: Variables,
};

export function ScriptsPage({ tab: requested }: { tab: string | undefined }) {
  const tab = TABS.find((name) => name === requested) ?? 'scripts';
  const Content = CONTENT[tab];
  const isAdmin = useIsAdmin();
  return (
    <>
      <h1 className="px-2 text-2xl font-bold">{t.scripts.title}</h1>
      {isAdmin && (
        <PageTabs
          label={t.scripts.title}
          tabs={TABS}
          current={tab}
          names={t.scripts.tabs}
          hrefOf={(name) => (name === 'scripts' ? pathTo('scripts') : pathTo('scripts', name))}
        />
      )}
      {tab === 'scripts' ? (
        <Content />
      ) : (
        <AdminOnly>
          <Content />
        </AdminOnly>
      )}
    </>
  );
}
