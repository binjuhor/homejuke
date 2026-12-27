import { queryOptions } from '@tanstack/react-query';
import { ApiError, goToLogin } from '../../api/client';
import { serverInfoQuery } from '../../api/queries';
import { t } from '../../i18n';
import type { Draft, Origin } from './script-editor';
import { isSigned } from './signature';

export interface AvailableScript {
  file: string;
  name: string;
  description: string;
  version: number;
}

/** Downloads through myMPD, which only allows the addresses of its own collections. */
async function download(uri: string): Promise<Uint8Array> {
  const response = await fetch(`/proxy?uri=${encodeURIComponent(uri)}`, { cache: 'no-store' }).catch(() => null);
  if (response?.status === 401) goToLogin();
  if (!response?.ok) throw new ApiError(t.scriptImport.unreachable);
  return new Uint8Array(await response.arrayBuffer());
}

/** Only returns text that was signed by the myMPD project. */
async function downloadSigned(uri: string): Promise<string> {
  const [content, signature] = await Promise.all([download(uri), download(`${uri}.sig`)]);
  if (!isSigned(content, new TextDecoder().decode(signature))) throw new ApiError(t.scriptImport.notSigned);
  return new TextDecoder().decode(content);
}

export function parseIndex(text: string): AvailableScript[] {
  const index = JSON.parse(text) as Record<string, { name: string; desc?: string; version: number }>;
  return Object.entries(index).map(([file, { name, desc = '', version }]) => ({
    file,
    name,
    description: desc,
    version,
  }));
}

/** The first line of a published script describes it, and the rest is code. */
export function parseScript(text: string): { draft: Draft; origin: Origin } {
  const end = text.indexOf('\n');
  const line = text.slice(0, end);
  try {
    const { name, order, file, version, arguments: inputs } = JSON.parse(line.slice(line.indexOf('{')));
    if (typeof name !== 'string' || typeof file !== 'string' || !Array.isArray(inputs)) throw new Error();
    return {
      draft: { name, order: Number(order) || 0, inputs: inputs.join('\n'), content: text.slice(end + 1) },
      origin: { file, version: Number(version) || 0 },
    };
  } catch {
    throw new ApiError(t.scriptImport.unreadable);
  }
}

export const importIndexQuery = queryOptions({
  queryKey: ['script-import'],
  queryFn: async ({ client }) => {
    const { scriptsImportUri } = await client.fetchQuery(serverInfoQuery);
    return parseIndex(await downloadSigned(`${scriptsImportUri}index.json`));
  },
  staleTime: 5 * 60_000,
});

export const importScriptQuery = (file: string) =>
  queryOptions({
    queryKey: ['script-import', file],
    queryFn: async ({ client }) => {
      const { scriptsImportUri } = await client.fetchQuery(serverInfoQuery);
      const script = parseScript(await downloadSigned(scriptsImportUri + file));
      // The signature doesn't cover the address, so an old or different script could be sent instead.
      if (script.origin.file !== file) throw new ApiError(t.scriptImport.unreadable);
      return script;
    },
    staleTime: 5 * 60_000,
  });
