import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Heart, ListPlus, Pencil, Plus, Search } from 'lucide-react';
import { type ReactNode, useDeferredValue, useState } from 'react';
import { ApiError, call } from '../../api/client';
import type { Station } from '../../api/types';
import { ActionTitle } from '../../components/action-title';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { LoadMore } from '../../components/load-more';
import { PageTabs } from '../../components/page-tabs';
import { QueryStatus } from '../../components/query-status';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { pathTo } from '../../lib/router';
import { PinButton } from '../home/pin-button';
import { AddButton } from '../scripts/add-button';
import { StationImage } from './station-image';
import { favouriteStationsQuery, stationsQuery } from './station-queries';

const TABS = ['favourites', 'find'] as const;

const MAX_BITRATE = 2048;

const saveStation = (station: Station, oldName = '') =>
  call('WEBRADIO_FAVORITE_SAVE', {
    name: station.Name,
    oldName,
    streamUri: station.StreamUri,
    genres: station.Genres,
    image: station.Image,
    homepage: station.Homepage,
    country: station.Country,
    region: station.Region,
    languages: station.Languages,
    codec: station.Codec,
    // The directory has a few with bits instead of kilobits, which myMPD refuses.
    bitrate: station.Bitrate > MAX_BITRATE ? 0 : station.Bitrate,
    description: station.Description,
  });

function useRefresh() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: favouriteStationsQuery.queryKey });
}

function StationRow({ station, action }: { station: Station; action?: ReactNode }) {
  const { Name: name, StreamUri: uri, Genres, Country, Codec, Bitrate, Homepage } = station;
  const refresh = useRefresh();
  const { data: favourites } = useQuery(favouriteStationsQuery);
  const favourite = favourites?.find((other) => other.StreamUri === uri);
  const play = useMutation({
    mutationFn: (now: boolean) => call('QUEUE_APPEND_URIS', { uris: [uri], play: now }),
    onSuccess: (_result, now) => {
      if (!now) showToast(t.song.queued(name));
    },
  });
  const toggle = useMutation({
    mutationFn: async () => {
      if (favourite) return call('WEBRADIO_FAVORITE_RM', { names: [favourite.Name] });
      // Favourites are kept by name, and saving would silently replace the other station.
      if (favourites?.some((other) => other.Name === name)) throw new ApiError(t.radio.nameTaken(name));
      return saveStation(station);
    },
    onSettled: refresh,
  });
  const quality = [Codec, Bitrate > 0 && t.radio.bitrate(Bitrate)].filter(Boolean).join(' ');
  const details = [Genres.filter(Boolean).join(', '), Country, quality].filter(Boolean).join(' · ');
  return (
    <li className="flex items-center gap-1 rounded-lg pl-2 hover:bg-surface">
      <button
        type="button"
        disabled={play.isPending}
        onClick={() => play.mutate(true)}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
      >
        <StationImage image={station.Image} name={name} />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate font-medium">
            <ActionTitle action={t.song.play} title={name} />
          </span>
          <span className="block truncate text-muted">{details}</span>
        </span>
      </button>
      <div className="flex shrink-0 text-muted max-sm:-space-x-1">
        {/* Anything but a web address could run code in this page. */}
        {/^https?:\/\//i.test(Homepage) && (
          <a
            href={Homepage}
            target="_blank"
            rel="noreferrer"
            aria-label={t.radio.website(name)}
            title={t.radio.website(name)}
            className="grid size-11 place-items-center rounded-full hover:text-ink"
          >
            <ExternalLink size={18} aria-hidden />
          </a>
        )}
        <IconButton
          icon={Heart}
          size={18}
          filled={Boolean(favourite)}
          disabled={!favourites || toggle.isPending}
          label={favourite ? t.song.removeFavourite(name) : t.song.addFavourite(name)}
          onClick={() => toggle.mutate()}
          className={favourite ? 'text-accent' : ''}
        />
        <IconButton icon={ListPlus} size={18} label={t.song.queue(name)} onClick={() => play.mutate(false)} />
        {action}
      </div>
    </li>
  );
}

const NEW: Station = {
  Name: '', StreamUri: '', Image: '', Homepage: '', Country: '', Region: '', Description: '', Codec: '', Bitrate: 0,
  Genres: [], Languages: [],
};

function StationForm({ station, onClose }: { station: Station | null; onClose: () => void }) {
  const refresh = useRefresh();
  const client = useQueryClient();
  const save = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (changed: Station) => {
      const others = await client.fetchQuery(favouriteStationsQuery);
      if (changed.Name !== station?.Name && others.some(({ Name }) => Name === changed.Name)) {
        throw new ApiError(t.radio.nameTaken(changed.Name));
      }
      await saveStation(changed, station?.Name);
    },
    onSettled: refresh,
  });
  const { Name, StreamUri, Genres, Image, Homepage } = station ?? NEW;
  const fields = [
    { name: 'name', label: t.common.name, value: Name, required: true, pattern: '.*\\S.*' },
    { name: 'uri', label: t.radio.address, value: StreamUri, required: true, pattern: '[a-z]+://.+', title: t.radio.addressRule },
    { name: 'genres', label: t.radio.genres, value: Genres.join(', ') },
    { name: 'image', label: t.radio.image, value: Image },
    { name: 'homepage', label: t.radio.homepage, value: Homepage },
  ];
  return (
    <Dialog
      title={station ? t.radio.edit(Name) : t.radio.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={(form) => {
        const text = (name: string) => String(form.get(name)).trim();
        return save.mutateAsync({
          ...(station ?? NEW),
          Name: text('name'),
          StreamUri: text('uri'),
          // A single genre can contain a comma, so don't take unchanged text apart.
          Genres:
            station && text('genres') === Genres.join(', ')
              ? Genres
              : text('genres').split(',').map((genre) => genre.trim()).filter(Boolean),
          Image: text('image'),
          Homepage: text('homepage'),
        });
      }}
    >
      {fields.map(({ label, value, ...input }) => (
        <label key={input.name} className="block text-sm">
          {label}
          <input {...input} defaultValue={value} autoComplete="off" className={fieldClass} />
        </label>
      ))}
    </Dialog>
  );
}

function Favourites() {
  const stations = useQuery(favouriteStationsQuery);
  const [editing, setEditing] = useState<Station | 'new' | null>(null);
  return (
    <>
      <AddButton icon={Plus} onClick={() => setEditing('new')}>
        {t.radio.add}
      </AddButton>
      <QueryStatus query={stations} isEmpty={stations.data?.length === 0} emptyText={t.radio.none} />
      <ul>
        {stations.data?.map((station) => (
          <StationRow
            key={station.Name}
            station={station}
            action={
              <>
                <IconButton icon={Pencil} size={18} label={t.radio.edit(station.Name)} onClick={() => setEditing(station)} />
                <PinButton name={station.Name} cmd="appendPlayQueue" options={['stream', station.StreamUri]} />
              </>
            }
          />
        ))}
      </ul>
      {editing && <StationForm station={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function FindStations() {
  const [typed, setTyped] = useState('');
  const text = useDeferredValue(typed.trim());
  const query = useInfiniteQuery(stationsQuery(text));
  const stations = query.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <div className="mb-4 flex h-12 items-center gap-3 rounded-full border border-line bg-surface px-4 focus-within:border-accent max-md:mx-2">
        <Search size={18} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          autoComplete="off"
          aria-label={t.radio.search}
          placeholder={t.radio.searchHint}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
        />
      </div>
      <div role="status">
        <QueryStatus
          query={query}
          isEmpty={stations.length === 0}
          emptyText={text ? t.radio.noMatch(text) : t.radio.noStations}
        />
      </div>
      <ul>
        {stations.map((station) => (
          <StationRow key={station.StreamUri} station={station} />
        ))}
      </ul>
      <LoadMore query={query} />
    </>
  );
}

export function RadioPage({ tab: requested }: { tab: string | undefined }) {
  const tab = TABS.find((name) => name === requested) ?? 'favourites';
  return (
    <>
      <h1 className="px-2 text-2xl font-bold">{t.radio.title}</h1>
      <PageTabs label={t.radio.title} tabs={TABS} current={tab} names={t.radio.tabs} hrefOf={(name) => pathTo('radio', name)} />
      {tab === 'favourites' ? <Favourites /> : <FindStations />}
    </>
  );
}
