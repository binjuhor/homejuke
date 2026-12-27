import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { ApiError, call } from '../../api/client';
import { playlistsQuery } from '../../api/library-queries';
import { serverInfoQuery } from '../../api/queries';
import type { SmartPlaylist } from '../../api/types';
import { Dialog, fieldClass } from '../../components/dialog';
import { t } from '../../i18n';
import { contains, parseContains, type Tag } from '../../lib/mpd-expression';

const text = t.smartPlaylist;
const DAY = 86_400;
const FIELDS = ['any', 'Title', 'Artist', 'Album', 'Genre', 'filename'] as const satisfies Tag[];
const STICKERS = ['playCount', 'skipCount', 'rating', 'like'] as const;
const OPS = ['gt', 'eq', 'lt'] as const;
const SORTS = ['', 'shuffle', 'Title', 'Artist', 'Album', 'Added', 'Added-ascending'] as const;

/** The choice that stands for the saved order. */
function orderOf({ sort, sortdesc }: SmartPlaylist): string {
  return sort === 'Added' && !sortdesc ? 'Added-ascending' : sort;
}

function orderFrom(choice: string, saved: SmartPlaylist | null): Pick<SmartPlaylist, 'sort' | 'sortdesc'> {
  // Keeps a direction that this form doesn't show, such as titles from Z to A.
  if (saved && saved.type !== 'sticker' && choice === orderOf(saved)) return { sort: saved.sort, sortdesc: saved.sortdesc };
  return { sort: choice.replace('-ascending', ''), sortdesc: choice === 'Added' };
}
const TYPES = ['search', 'newest', 'sticker'] as const;

const isKnown = <T extends string>(list: readonly T[], value: string): value is T => list.includes(value as T);

/** Options with readable names. A value from classic myMPD that isn't among them is kept as it is. */
function Choices<T extends string>({ of, names, saved }: { of: readonly T[]; names: Record<T, string>; saved?: string }) {
  return (
    <>
      {saved !== undefined && !isKnown(of, saved) && <option>{saved}</option>}
      {of.map((value) => (
        <option key={value} value={value}>
          {names[value]}
        </option>
      ))}
    </>
  );
}

function save(playlist: SmartPlaylist): Promise<unknown> {
  const { type, ...params } = playlist;
  switch (type) {
    case 'search':
      return call('SMARTPLS_SEARCH_SAVE', params as Omit<typeof playlist & { type: 'search' }, 'type'>);
    case 'newest':
      return call('SMARTPLS_NEWEST_SAVE', params as Omit<typeof playlist & { type: 'newest' }, 'type'>);
    case 'sticker':
      return call('SMARTPLS_STICKER_SAVE', params as Omit<typeof playlist & { type: 'sticker' }, 'type'>);
  }
}

function Label({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      {name}
      {children}
    </label>
  );
}

/** The rules of a playlist that myMPD fills by itself. */
export function SmartPlaylistForm({ playlist, onClose }: { playlist: SmartPlaylist | null; onClose: () => void }) {
  const client = useQueryClient();
  const { data: server } = useQuery(serverInfoQuery);
  const [type, setType] = useState<SmartPlaylist['type']>(playlist?.type ?? 'search');
  const search = playlist?.type === 'search' ? playlist : null;
  const newest = playlist?.type === 'newest' ? playlist : null;
  const sticker = playlist?.type === 'sticker' ? playlist : null;
  const simple = search ? parseContains(search.expression) : { tag: 'any', text: '' };
  // Classic myMPD can save rules that have more parts than this form.
  const isSimple = simple !== null && isKnown(FIELDS, simple.tag);
  const types = TYPES.filter((name) => name !== 'sticker' || server?.hasStickers || playlist?.type === name);

  const savedOrder = playlist && playlist.type !== 'sticker' ? orderOf(playlist) : undefined;

  const saving = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (changed: SmartPlaylist) => {
      if (!playlist) {
        // myMPD would replace the other playlist without asking.
        const others = await client.fetchQuery({ ...playlistsQuery, staleTime: 0 });
        if (others.some(({ uri }) => uri === changed.plist)) throw new ApiError(text.nameTaken(changed.plist));
      }
      await save(changed);
    },
    onSettled: () => {
      for (const key of ['playlists', 'playlist-songs', 'smart-playlist']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
    },
  });

  function confirm(form: FormData): Promise<unknown> {
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const shared = {
      plist: playlist?.plist ?? value('name'),
      maxentries: Number(value('maxentries')),
      ...orderFrom(value('sort'), playlist),
    };
    if (type === 'newest') return saving.mutateAsync({ ...shared, type, timerange: Math.round(Number(value('days')) * DAY) });
    if (type === 'sticker') {
      return saving.mutateAsync({
        ...shared,
        type,
        sticker: value('sticker'),
        op: value('op'),
        value: value('value'),
        sort: sticker?.sort ?? 'value_int',
        sortdesc: sticker?.sortdesc ?? true,
      });
    }
    const expression = isSimple ? contains(value('field') as Tag, value('text')) : value('expression');
    return saving.mutateAsync({ ...shared, type, expression });
  }

  return (
    <Dialog
      title={playlist ? text.edit : text.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={confirm}
    >
      <p className="text-sm text-muted">{text.hint}</p>
      {!playlist && (
        <Label name={t.common.name}>
          <input name="name" required pattern=".*\S.*" maxLength={200} autoComplete="off" className={fieldClass} />
        </Label>
      )}
      <Label name={text.type}>
        <select value={type} onChange={(event) => setType(event.target.value as typeof type)} className={fieldClass}>
          <Choices of={types} names={text.types} />
        </select>
      </Label>
      {type === 'search' && isSimple && (
        <>
          <Label name={text.field}>
            <select name="field" defaultValue={simple.tag} className={fieldClass}>
              <Choices of={FIELDS} names={text.fields} />
            </select>
          </Label>
          <Label name={text.text}>
            <input name="text" required pattern=".*\S.*" defaultValue={simple.text} autoComplete="off" className={fieldClass} />
          </Label>
        </>
      )}
      {type === 'search' && !isSimple && (
        <Label name={text.expression}>
          <input name="expression" required defaultValue={search?.expression} autoComplete="off" className={fieldClass} />
        </Label>
      )}
      {type === 'newest' && (
        <Label name={text.days}>
          <input
            type="number"
            name="days"
            required
            min={newest ? undefined : 1}
            step="any"
            defaultValue={newest ? newest.timerange / DAY : 30}
            className={fieldClass}
          />
        </Label>
      )}
      {type === 'sticker' && (
        <>
          <Label name={text.sticker}>
            <select name="sticker" defaultValue={sticker?.sticker} className={fieldClass}>
              <Choices of={STICKERS} names={text.stickers} saved={sticker?.sticker} />
            </select>
          </Label>
          <div className="grid grid-cols-2 gap-3">
            <Label name={text.compare}>
              <select name="op" defaultValue={sticker?.op} className={fieldClass}>
                <Choices of={OPS} names={text.ops} saved={sticker?.op} />
              </select>
            </Label>
            <Label name={text.value}>
              <input name="value" required defaultValue={sticker?.value ?? '0'} autoComplete="off" className={fieldClass} />
            </Label>
          </div>
        </>
      )}
      {type !== 'sticker' && (
        <Label name={text.sort}>
          <select name="sort" defaultValue={savedOrder ?? ''} className={fieldClass}>
            <Choices of={SORTS} names={text.sorts} saved={savedOrder} />
          </select>
        </Label>
      )}
      <Label name={text.max}>
        <input type="number" name="maxentries" required min={0} defaultValue={playlist?.maxentries ?? 0} className={fieldClass} />
      </Label>
    </Dialog>
  );
}
