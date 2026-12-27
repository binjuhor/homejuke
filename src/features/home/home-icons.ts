import { queryOptions } from '@tanstack/react-query';
import { ApiError, call } from '../../api/client';
import type { HomeIcon, Methods } from '../../api/types';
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

type Place = 'APPEND' | 'REPLACE' | 'INSERT';

const QUEUE_COMMANDS: Record<string, { place: Place; play: boolean }> = {
  appendQueue: { place: 'APPEND', play: false },
  appendPlayQueue: { place: 'APPEND', play: true },
  insertAfterCurrentQueue: { place: 'INSERT', play: false },
  insertPlayAfterCurrentQueue: { place: 'INSERT', play: true },
  replaceQueue: { place: 'REPLACE', play: false },
  replacePlayQueue: { place: 'REPLACE', play: true },
};

/** Right after the current song. */
const NEXT = { to: 0, whence: 1 };

function queueAction(type: string, ids: string[], place: Place, play: boolean): Action {
  const send = <K extends 'URIS' | 'ALBUMS' | 'PLAYLISTS' | 'SEARCH' | 'ALBUM_TAG'>(
    what: K,
    params: Omit<Methods[`QUEUE_APPEND_${K}`]['params'], 'play'>,
  ): Action => {
    const all = { ...params, play, ...(place === 'INSERT' && NEXT) };
    return { kind: 'queue', add: () => call(`QUEUE_${place}_${what}`, all as never) };
  };
  const [first = '', second = '', third = ''] = ids;
  switch (type) {
    case 'plist':
    case 'smartpls':
      return send('PLAYLISTS', { plists: ids });
    case 'album':
      return send('ALBUMS', { albumids: ids });
    case 'song':
    case 'stream':
    case 'dir':
    // Classic myMPD wraps these in an address of its own, which only adds the same stream.
    case 'webradio':
      return send('URIS', { uris: ids });
    case 'search':
      return send('SEARCH', { expression: first, sort: second, sortdesc: third === 'true' });
    case 'disc':
    case 'work':
      return send('ALBUM_TAG', { albumid: first, tag: type, value: second });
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
  return queue && rest.length > 0 ? queueAction(first, rest, queue.place, queue.play) : { kind: 'classic' };
}

/** Icons have no ID, only a position, which may have changed on another device. */
export async function checkPosition(icon: HomeIcon, position: number): Promise<void> {
  const { data } = await call('HOME_ICON_LIST', { offset: 0, limit: 100 });
  if (JSON.stringify(data[position]) !== JSON.stringify(icon)) throw new ApiError(t.shortcuts.changed);
}
