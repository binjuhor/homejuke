import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { fieldClass } from '../../components/dialog';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { PageLink, pathTo } from '../../lib/router';
import { importIndexQuery, importScriptQuery } from './import';
import { OriginLink, ScriptEditor } from './script-editor';
import { scriptsQuery } from './scripts-query';

/** Scripts published by the myMPD project. */
export function ImportListPage() {
  const available = useQuery(importIndexQuery);
  const { data: installed } = useQuery(scriptsQuery);
  const [filter, setFilter] = useState('');
  const wanted = filter.trim().toLowerCase();
  const shown =
    available.data?.filter(({ name, description }) => `${name} ${description}`.toLowerCase().includes(wanted)) ?? [];
  return (
    <>
      <PageLink href={pathTo('scripts')} className="mx-2 inline-flex h-10 items-center gap-2 text-sm text-muted">
        <ArrowLeft size={16} aria-hidden /> {t.scripts.tabs.scripts}
      </PageLink>
      <h1 className="px-2 text-2xl font-bold">{t.scriptImport.title}</h1>
      <p className="mt-1 mb-4 px-2 text-sm text-muted">{t.scriptImport.hint}</p>
      <div className="mb-4 px-2">
        <input
          type="search"
          aria-label={t.scriptImport.filter}
          placeholder={t.scriptImport.filter}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className={fieldClass}
        />
      </div>
      <QueryStatus query={available} isEmpty={shown.length === 0} emptyText={t.scriptImport.none} />
      <ul>
        {shown.map(({ file, name, description, version }) => {
          const existing = installed?.find((script) => script.file === file);
          const upToDate = existing && existing.version >= version;
          return (
            <li key={file} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium">{name}</p>
                <p className="text-muted">{description}</p>
              </div>
              {upToDate ? (
                <span className="shrink-0 px-4 text-sm text-muted">{t.scriptImport.installed}</span>
              ) : (
                <PageLink
                  href={pathTo('scripts', 'import', file)}
                  aria-label={existing ? t.scriptImport.updateScript(name) : t.scriptImport.importScript(name)}
                  className="flex h-10 shrink-0 items-center rounded-full border border-line px-4 text-sm font-semibold"
                >
                  {existing ? t.scriptImport.update : t.scriptImport.import}
                </PageLink>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Shows the code of a published script. Nothing is installed until it is saved. */
export function ImportScriptPage({ file }: { file: string }) {
  const script = useQuery(importScriptQuery(file));
  const scripts = useQuery(scriptsQuery);
  if (!script.data) return <QueryStatus query={script} isEmpty={false} />;
  if (!scripts.data) return <QueryStatus query={scripts} isEmpty={false} />;
  const { draft, origin } = script.data;
  const existing = scripts.data.find((installed) => installed.file === file);
  return (
    <ScriptEditor
      draftKey={`import ${file}`}
      // An update keeps the name and position the user gave the script, which timers and shortcuts rely on.
      original={existing ? { ...draft, name: existing.name, order: existing.order } : draft}
      savedAs={existing?.name ?? ''}
      origin={origin}
      notice={
        <p className="mb-4 rounded-lg bg-surface p-3 text-sm">
          {t.scriptImport.review} {existing && `${t.scriptImport.overwrites} `}
          <OriginLink file={file} />
        </p>
      }
    />
  );
}
