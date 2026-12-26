import { queryOptions } from '@tanstack/react-query';
import { ApiError, call } from '../../api/client';
import type { HomeIcon } from '../../api/types';
import { t } from '../../i18n';

/** Shared with classic myMPD, so existing shortcuts show up here and new ones there. */
export const homeIconsQuery = queryOptions({
  queryKey: ['home'],
  queryFn: async () => (await call('HOME_ICON_LIST', { offset: 0, limit: 100 })).data,
  staleTime: 60_000,
});

export type Action =
  | { kind: 'script'; script: string; arguments: string[] }
  | { kind: 'queue'; add: () => Promise<unknown> }
  | { kind: 'link'; href: string }
  /** Something only the classic UI can do. */
  | { kind: 'classic' };

const QUEUE_COMMANDS: Record<string, { replace: boolean; play: boolean }> = {
  appendQueue: { replace: false, play: false },
  appendPlayQueue: { replace: false, play: true },
  replaceQueue: { replace: true, play: false },
  replacePlayQueue: { replace: true, play: true },
};

function queueAction(type: string, ids: string[], { replace, play }: { replace: boolean; play: boolean }): Action {
  switch (type) {
    case 'plist':
    case 'smartpls':
      return {
        kind: 'queue',
        add: () => call(replace ? 'QUEUE_REPLACE_PLAYLISTS' : 'QUEUE_APPEND_PLAYLISTS', { plists: ids, play }),
      };
    case 'album':
      return {
        kind: 'queue',
        add: () => call(replace ? 'QUEUE_REPLACE_ALBUMS' : 'QUEUE_APPEND_ALBUMS', { albumids: ids, play }),
      };
    case 'song':
    case 'stream':
    case 'dir':
      return {
        kind: 'queue',
        add: () => call(replace ? 'QUEUE_REPLACE_URIS' : 'QUEUE_APPEND_URIS', { uris: ids, play }),
      };
    default:
      return { kind: 'classic' };
  }
}

export function actionOf({ cmd = '', options = [] }: HomeIcon): Action {
  const [first = '', ...rest] = options;
  if (cmd === 'execScriptFromOptions' && first) {
    return { kind: 'script', script: first, arguments: rest[0] ? rest[0].split(',') : [] };
  }
  // Anything but a web address, such as "javascript:", could run code in this page.
  if (cmd === 'openExternalLink' && /^https?:\/\//i.test(first)) return { kind: 'link', href: first };
  const queue = Object.hasOwn(QUEUE_COMMANDS, cmd) ? QUEUE_COMMANDS[cmd] : undefined;
  return queue && rest.length > 0 ? queueAction(first, rest, queue) : { kind: 'classic' };
}

/** Icons have no ID, only a position, which may have changed on another device. */
export async function checkPosition(icon: HomeIcon, position: number): Promise<void> {
  const { data } = await call('HOME_ICON_LIST', { offset: 0, limit: 100 });
  if (JSON.stringify(data[position]) !== JSON.stringify(icon)) throw new ApiError(t.shortcuts.changed);
}
