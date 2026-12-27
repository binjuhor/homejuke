import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { type KeyboardEvent, lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { ApiError, call } from '../../api/client';
import { serverInfoQuery } from '../../api/queries';
import type { Methods } from '../../api/types';
import { ConfirmDelete } from '../../components/confirm-delete';
import { fieldClass } from '../../components/dialog';
import { QueryStatus } from '../../components/query-status';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { navigate, PageLink, pathTo } from '../../lib/router';
import { scriptsQuery } from './scripts-query';
import { useRunScript } from './use-run-script';

/** Loaded when needed, since most visits never open a script. */
const CodeEditor = lazy(() => import('./code-editor'));

export interface Draft {
  name: string;
  order: number;
  /** One input per line. */
  inputs: string;
  content: string;
}

/** Where an imported script comes from. */
export interface Origin {
  file: string;
  version: number;
}

const LOCAL: Origin = { file: '', version: 0 };

/** Unsaved changes and the version they started from, kept while visiting other pages. */
const drafts = new Map<string, { draft: Draft; base: Draft }>();

const inputList = (inputs: string): string[] =>
  inputs
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const isSame = (a: Draft, b: Draft) =>
  a.name === b.name && a.order === b.order && a.inputs === b.inputs && a.content === b.content;

const toDraft = ({ script, metadata, content }: Methods['SCRIPT_GET']['result']): Draft => ({
  name: script,
  order: metadata.order,
  inputs: (metadata.arguments ?? []).join('\n'),
  content,
});

interface EditorProps {
  /** Tells unsaved changes of different scripts apart. */
  draftKey: string;
  original: Draft;
  /** Name of the script to replace. Empty for a new one. */
  savedAs: string;
  origin?: Origin;
  /** Shown while importing, when even an unchanged script needs saving. */
  notice?: ReactNode;
}

export function ScriptEditor({ draftKey, original, savedAs, origin = LOCAL, notice }: EditorProps) {
  const client = useQueryClient();
  const run = useRunScript();
  const [saved, setSaved] = useState(drafts.get(draftKey)?.base ?? original);
  const [draft, setDraft] = useState(drafts.get(draftKey)?.draft ?? original);
  const changed = !isSame(draft, saved);
  const name = draft.name.trim();

  function change(part: Partial<Draft>): void {
    const next = { ...draft, ...part };
    setDraft(next);
    if (isSame(next, saved)) drafts.delete(draftKey);
    else drafts.set(draftKey, { draft: next, base: saved });
  }

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  const check = useMutation({
    meta: { shownInPlace: true },
    mutationFn: () => call('SCRIPT_VALIDATE', { script: name, content: draft.content }),
    onSuccess: () => showToast(t.scriptEditor.valid),
  });
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (toSave: Draft) => {
      // myMPD would replace the other script without asking.
      const scripts = await client.fetchQuery({ ...scriptsQuery, staleTime: 0 });
      if (name !== savedAs && scripts.some((script) => script.name === name)) {
        throw new ApiError(t.scriptEditor.nameTaken(name));
      }
      // An import is meant to replace what is installed, and says so.
      if (savedAs && !notice) {
        const current = toDraft(await call('SCRIPT_GET', { script: savedAs }));
        if (!isSame(current, saved)) {
          setSaved(current);
          drafts.set(draftKey, { draft: toSave, base: current });
          throw new ApiError(t.scriptEditor.changed);
        }
      }
      await call('SCRIPT_SAVE', {
        script: name,
        oldscript: savedAs,
        order: toSave.order,
        arguments: inputList(toSave.inputs),
        content: toSave.content,
        ...origin,
      });
    },
    onSuccess: (_result, toSave) => {
      // Keep what was typed while saving.
      const typed = drafts.get(draftKey)?.draft;
      if (typed === toSave) drafts.delete(draftKey);
      else if (typed) drafts.set(draftKey, { draft: typed, base: toSave });
      setSaved(toSave);
      showToast(t.scriptEditor.saved(name));
      void client.invalidateQueries({ queryKey: ['scripts'] });
      const page = pathTo('script', name);
      if (page !== window.location.hash) navigate(page, { replace: true });
    },
  });
  const remove = useMutation({
    meta: { shownInPlace: true },
    mutationFn: () => call('SCRIPT_RM', { script: savedAs }),
    onSuccess: () => {
      drafts.delete(draftKey);
      void client.invalidateQueries({ queryKey: ['scripts'] });
      navigate(pathTo('scripts'), { replace: true });
    },
  });
  const busy = save.isPending || check.isPending;
  const problem = save.error ?? check.error;
  const buttonClass = 'h-10 rounded-full border border-line bg-canvas px-4 text-sm font-semibold disabled:opacity-50';
  const saveButton = useRef<HTMLButtonElement>(null);

  function saveWithKeyboard(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    // Does nothing while the button is disabled.
    saveButton.current?.click();
  }

  return (
    <div className="px-2">
      <PageLink href={pathTo('scripts')} className="inline-flex h-10 items-center gap-2 text-sm text-muted">
        <ArrowLeft size={16} aria-hidden /> {t.scripts.tabs.scripts}
      </PageLink>
      <div className="mb-4 flex items-center gap-2">
        <h1 className="min-w-0 flex-1 text-2xl font-bold break-words">{savedAs || t.scriptEditor.newScript}</h1>
        {savedAs && (
          <ConfirmDelete
            label={t.scriptEditor.remove}
            question={t.scriptEditor.removeQuestion(savedAs)}
            detail={t.scriptEditor.removeDetail}
            onDelete={() => remove.mutateAsync()}
          />
        )}
      </div>
      {notice}
      {/* Deleting asks in a form of its own, which must stay outside this one. */}
      <form
        onKeyDown={saveWithKeyboard}
        onSubmit={(event) => {
          event.preventDefault();
          check.reset();
          save.mutate(draft);
        }}
        className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]"
      >
        <div className="flex flex-col gap-4">
          <label className="block text-sm">
            {t.common.name}
            <input
              required
              pattern=".*\S.*"
              maxLength={200}
              autoComplete="off"
              value={draft.name}
              onChange={(event) => change({ name: event.target.value })}
              className={fieldClass}
            />
          </label>
          {savedAs && name !== savedAs && <p className="text-sm text-accent">{t.scriptEditor.renameHint}</p>}
          <div>
            <label className="block text-sm">
              {t.scriptEditor.inputs}
              <textarea
                rows={3}
                spellCheck={false}
                autoCapitalize="off"
                value={draft.inputs}
                onChange={(event) => change({ inputs: event.target.value })}
                aria-describedby="script-inputs-hint"
                className={`${fieldClass} h-auto py-2 font-mono md:text-sm`}
              />
            </label>
            <p id="script-inputs-hint" className="mt-2 text-xs text-muted">
              {t.scriptEditor.inputsHint}
            </p>
          </div>
          <div>
            <label className="block text-sm">
              {t.scriptEditor.order}
              <input
                type="number"
                required
                min={0}
                max={99}
                value={Number.isNaN(draft.order) ? '' : draft.order}
                onChange={(event) => change({ order: event.target.valueAsNumber })}
                aria-describedby="script-order-hint"
                className={fieldClass}
              />
            </label>
            <p id="script-order-hint" className="mt-2 text-xs text-muted">
              {t.scriptEditor.orderHint}
            </p>
          </div>
        </div>
        <div className="min-w-0">
          <div className="overflow-hidden rounded-lg border border-line">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface p-2">
              <span aria-hidden className="mr-auto w-full pl-2 text-sm font-semibold sm:w-auto">
                {t.scriptEditor.code}
              </span>
              {changed && (
                <button type="button" disabled={busy} onClick={() => change(saved)} className={buttonClass}>
                  {t.scriptEditor.discard}
                </button>
              )}
              <button
                type="button"
                disabled={busy || !name}
                onClick={() => {
                  save.reset();
                  check.mutate();
                }}
                className={buttonClass}
              >
                {t.scriptEditor.check}
              </button>
              {savedAs && !changed && !notice && (
                <button type="button" onClick={() => run(savedAs, inputList(saved.inputs))} className={buttonClass}>
                  {t.scripts.run}
                </button>
              )}
              <button
                ref={saveButton}
                disabled={busy || (!changed && savedAs !== '' && !notice)}
                className="h-10 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent disabled:opacity-50"
              >
                {t.common.save}
              </button>
            </div>
            {problem && (
              <p role="alert" className="border-b border-line px-4 py-3 text-sm break-words text-accent">
                {problem.message}
              </p>
            )}
            <div className="h-[60dvh] min-h-72 lg:h-[calc(100dvh-21rem)] lg:min-h-96">
              <Suspense>
                <CodeEditor
                  label={t.scriptEditor.code}
                  value={draft.content}
                  onChange={(content) => change({ content })}
                />
              </Suspense>
            </div>
          </div>
          <p className="mt-2 hidden text-xs text-muted md:block">{t.scriptEditor.keysHint}</p>
        </div>
      </form>
    </div>
  );
}

const NEW: Draft = { name: '', order: 1, inputs: '', content: '' };

export function NewScriptPage() {
  return <ScriptEditor draftKey="new" original={NEW} savedAs="" />;
}

const scriptQuery = (name: string) =>
  queryOptions({
    queryKey: ['script', name],
    queryFn: () => call('SCRIPT_GET', { script: name }),
    // Always start from what is on the server now.
    gcTime: 0,
  });

/** Folder of an imported script in the official collection, where its documentation is. */
export function OriginLink({ file }: { file: string }) {
  const { data: server } = useQuery(serverInfoQuery);
  if (!server) return null;
  const folder = file.split('/').slice(0, -1).map(encodeURIComponent).join('/');
  return (
    <a
      href={server.scriptsUri + folder}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-accent underline"
    >
      {t.scriptImport.documentation} <ExternalLink size={14} aria-hidden />
    </a>
  );
}

export function EditScriptPage({ name }: { name: string }) {
  const script = useQuery(scriptQuery(name));
  if (!script.data) return <QueryStatus query={script} isEmpty={false} />;
  const { file = '', version = 0 } = script.data.metadata;
  return (
    <>
      <ScriptEditor
        draftKey={`script ${name}`}
        original={toDraft(script.data)}
        savedAs={name}
        origin={file ? { file, version } : undefined}
      />
      {file && (
        <p className="mt-6 px-2 text-sm text-muted">
          {t.scriptImport.importedVersion(version)} <OriginLink file={file} />
        </p>
      )}
    </>
  );
}
