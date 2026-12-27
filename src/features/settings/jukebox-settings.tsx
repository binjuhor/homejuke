import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, call } from '../../api/client';
import { playlistsQuery } from '../../api/library-queries';
import { playerStateQuery, serverInfoQuery, settingsQuery } from '../../api/queries';
import type { QueueSong, SettingValues } from '../../api/types';
import { IconButton } from '../../components/icon-button';
import { t } from '../../i18n';
import { songArtist, songTitle } from '../../lib/song-text';
import { AddButton } from '../scripts/add-button';
import type { SettingField } from './setting-fields';
import { SettingsForm } from './settings-form';

const text = t.settings.jukebox;
const MAX_SECONDS = 2_147_483_647;
/** myMPD accepts the mode first and gives up a moment later. */
const GIVES_UP_AFTER_MS = 1000;

const loadJukebox = () =>
  call('JUKEBOX_LIST', { offset: 0, limit: 50, expression: '', fields: ['Title', 'Artist', 'Album', 'Duration'] });

const jukeboxQuery = queryOptions({ queryKey: ['jukebox'], queryFn: loadJukebox });

function fieldsFor(playlists: string[], tags: string[]): SettingField[] {
  return [
    {
      kind: 'select',
      name: 'jukeboxMode',
      label: text.mode,
      hint: text.modeHint,
      choices: [
        ['off', text.modes.off],
        ['song', text.modes.song],
        ['album', text.modes.album],
        ['script', text.modes.script],
      ],
    },
    {
      kind: 'select',
      name: 'jukeboxPlaylist',
      label: text.playlist,
      choices: [['Database', text.wholeLibrary], ...playlists.map((name) => [name, name] as const)],
    },
    { kind: 'number', name: 'jukeboxQueueLength', label: text.queueLength, min: 1, max: 999 },
    { kind: 'select', name: 'jukeboxUniqTag', label: text.unique, choices: tags.map((tag) => [tag, tag] as const) },
    { kind: 'number', name: 'jukeboxMinSongDuration', label: text.minDuration, min: 0, max: MAX_SECONDS },
    { kind: 'number', name: 'jukeboxMaxSongDuration', label: text.maxDuration, hint: text.maxHint, min: 0, max: MAX_SECONDS },
    { kind: 'text', name: 'jukeboxFilterInclude', label: text.include, hint: text.filterHint },
    { kind: 'text', name: 'jukeboxFilterExclude', label: text.exclude },
    { kind: 'number', name: 'jukeboxLastPlayed', label: text.lastPlayed, hint: text.stickerHint, min: 0, max: 5000 },
    { kind: 'switch', name: 'jukeboxIgnoreHated', label: text.ignoreHated, hint: text.stickerHint },
    { kind: 'switch', name: 'jukeboxAutostart', label: text.autostart },
  ];
}

function Upcoming() {
  const client = useQueryClient();
  const jukebox = useQuery(jukeboxQuery);
  const refresh = () => client.invalidateQueries({ queryKey: jukeboxQuery.queryKey });
  const remove = useMutation({
    mutationFn: async ({ uri, Pos }: QueueSong) => {
      // Entries only have a position, which shifts whenever the jukebox adds a song.
      const current = (await loadJukebox()).data.find((song) => song.Pos === Pos);
      if (current?.uri !== uri) throw new ApiError(text.changed);
      await call('JUKEBOX_RM', { positions: [Pos] });
    },
    onSettled: refresh,
  });
  const restart = useMutation({ mutationFn: () => call('JUKEBOX_RESTART'), onSettled: refresh });
  const songs = jukebox.data?.data ?? [];
  if (songs.length === 0) return null;
  return (
    <section aria-label={text.upcoming}>
      <h2 className="mb-3 text-lg font-semibold">{text.upcoming}</h2>
      <div className="-mx-2">
        <AddButton icon={RefreshCw} onClick={() => restart.mutate()}>
          {text.reshuffle}
        </AddButton>
      </div>
      <ul>
        {songs.map((song) => {
          // In album mode, entries are albums.
          const title = song.Title ? songTitle(song) : song.Album;
          return (
            <li key={`${song.Pos} ${song.uri}`} className="flex items-center gap-2 rounded-lg px-2 hover:bg-surface">
              <span className="min-w-0 flex-1 py-2 text-sm">
                <span className="block truncate font-medium">{title}</span>
                <span className="block truncate text-muted">{songArtist(song)}</span>
              </span>
              <IconButton
                icon={X}
                size={18}
                label={text.remove(title)}
                disabled={remove.isPending || jukebox.isFetching}
                onClick={() => remove.mutate(song)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Keeps the queue filled with random music. */
export function JukeboxSettings({ values }: { values: SettingValues }) {
  const playlists = useQuery(playlistsQuery);
  const server = useQuery(serverInfoQuery);
  const client = useQueryClient();
  const problem = useQuery(playerStateQuery).data?.lastJukeboxError;
  const [restarts, setRestarts] = useState(0);
  const wasOn = values.jukeboxMode !== 'off';
  useEffect(() => {
    // The jukebox has just turned itself off, and myMPD sends no event for that.
    if (!problem || !wasOn) return;
    void client.invalidateQueries({ queryKey: ['options'] });
    void client.fetchQuery(settingsQuery).then(() => setRestarts((count) => count + 1));
  }, [client, problem, wasOn]);

  async function save(changes: SettingValues): Promise<void> {
    await call('PLAYER_OPTIONS_SET', changes);
    if ((changes.jukeboxMode ?? 'off') === 'off') return;
    await new Promise((resolve) => setTimeout(resolve, GIVES_UP_AFTER_MS));
    const { partition } = await call('SETTINGS_GET');
    if (partition.jukeboxMode === 'off') throw new ApiError(text.stillOff);
  }

  // The choices must be complete before the form shows the current one.
  if (playlists.isPending || server.isPending) return <p className="py-12 text-center text-muted">{t.collection.loading}</p>;
  const withCurrent = (names: string[], current: unknown) => [...new Set([...names, String(current)])];
  const names = withCurrent(playlists.data?.map(({ uri }) => uri) ?? [], values.jukeboxPlaylist);
  const tags = withCurrent(server.data?.tags ?? [], values.jukeboxUniqTag);
  return (
    <>
      {problem && (
        <p role="alert" className="mb-4 rounded-xl bg-surface p-4 text-sm">
          {text.turnedOff} <span className="text-muted">({problem})</span>
        </p>
      )}
      <SettingsForm
        // Starts again when the jukebox turned itself off.
        key={restarts}
        title={text.title}
        fields={fieldsFor(names.filter((name) => name !== 'Database'), tags)}
        values={values}
        save={save}
      >
        <p className="mb-4 text-sm text-muted">{text.hint}</p>
      </SettingsForm>
      <Upcoming />
    </>
  );
}
