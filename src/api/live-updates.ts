import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { showToast } from '../components/toasts';
import { askScriptQuestion, type ScriptQuestion } from '../features/scripts/script-form-store';
import { elapsedAt } from '../features/player/progress';
import { call, formatServerMessage } from './client';
import { currentSongQuery, optionsQuery, playerStateQuery, queueQuery, withArrivalTime } from './queries';
import { announceScriptEnd } from './script-results';
import type { SocketEvent } from './socket';
import type { PlayerState, ServerMessage, TimedPlayerState } from './types';

/** The message is sent just before the new album list is in place. */
const ALBUMS_READY_MS = 500;

/** Drops any request already under way, since its reply may describe the old situation. */
async function refetch(client: QueryClient, queryKey: QueryKey): Promise<void> {
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}

/** After a break, anything may have changed, except covers and names, which are slow to load. */
export async function refreshAll(client: QueryClient): Promise<void> {
  await client.invalidateQueries({
    predicate: ({ queryKey }) => !['cover', 'song-name'].includes(String(queryKey[0])),
  });
}

function applyState(client: QueryClient, state: PlayerState): void {
  const previous = client.getQueryData(playerStateQuery.queryKey);
  client.setQueryData(playerStateQuery.queryKey, withArrivalTime(state));
  if (state.lastError && state.lastError !== previous?.lastError) showToast(state.lastError, 'error');
  const queueChanged = previous?.queueVersion !== state.queueVersion;
  // Streams change title mid-song, which only shows up as a new queue version.
  if (queueChanged || previous?.currentSongId !== state.currentSongId) {
    void refetch(client, currentSongQuery.queryKey);
  }
  if (queueChanged) {
    void refetch(client, queueQuery.queryKey);
  }
}

/** Times are whole seconds, so replacing a matching state would make progress jump back. */
function isSame(known: TimedPlayerState, state: PlayerState): boolean {
  return (
    known.state === state.state &&
    known.currentSongId === state.currentSongId &&
    known.queueVersion === state.queueVersion &&
    known.volume === state.volume &&
    known.totalTime === state.totalTime &&
    known.lastJukeboxError === state.lastJukeboxError &&
    Math.abs(elapsedAt(known, Date.now()) - state.elapsedTime) < 2
  );
}

/**
 * Asks for the state instead of waiting for an event. myMPD sometimes drops
 * events while it is reading cover art.
 */
export async function syncState(client: QueryClient): Promise<void> {
  const startedAt = Date.now();
  const state = await call('PLAYER_STATE').catch(() => null);
  const known = client.getQueryState(playerStateQuery.queryKey);
  if (!state || (known?.data && (known.dataUpdatedAt >= startedAt || isSame(known.data, state)))) return;
  applyState(client, state);
}

/** Repairs everything a lost event could have left out of date. */
export async function syncAll(client: QueryClient): Promise<void> {
  await Promise.all([syncState(client), client.invalidateQueries({ queryKey: optionsQuery.queryKey })]);
}

/** Applies one myMPD event to the query cache, which updates every open view. */
export function applyEvent(client: QueryClient, { method, params }: SocketEvent): void {
  switch (method) {
    case 'update_state':
    case 'update_queue':
      applyState(client, params as PlayerState);
      break;
    case 'update_volume': {
      const { volume } = params as { volume: number };
      client.setQueryData(playerStateQuery.queryKey, (state) => state && { ...state, volume });
      break;
    }
    case 'update_options':
      void refetch(client, optionsQuery.queryKey);
      // The jukebox turns itself off when it runs out of songs.
      void refetch(client, ['jukebox']);
      break;
    case 'update_stored_playlist':
      for (const key of ['playlists', 'playlist-songs']) void refetch(client, [key]);
      // Hearts still being saved would flip back. They refresh once the last one is saved.
      if (client.isMutating({ mutationKey: ['favourites'] }) === 0) void refetch(client, ['favourites']);
      break;
    case 'update_database':
    case 'update_finished':
      void refetch(client, ['library']);
      break;
    case 'update_last_played':
      void refetch(client, ['recent']);
      break;
    case 'update_outputs':
      void refetch(client, ['outputs']);
      break;
    case 'update_jukebox':
      void refetch(client, ['jukebox']);
      break;
    case 'update_home':
      void refetch(client, ['home']);
      break;
    case 'script_dialog':
      askScriptQuestion(params as ScriptQuestion);
      break;
    case 'mpd_connected':
    case 'update_names':
      void refreshAll(client);
      break;
    case 'mpd_disconnected':
      client.setQueryData(optionsQuery.queryKey, { mpdConnected: false });
      break;
    case 'notify': {
      const message = params as ServerMessage;
      const failed = isProblem(message.severity);
      // Other good news is internal, such as finished cache updates.
      if (failed || message.facility === 'script') showToast(notificationText(message), failed ? 'error' : 'info');
      if (message.facility === 'script') announceScriptEnd(!failed);
      // myMPD rebuilds its album list a while after "update_database", and only this says it is done.
      if (message.facility === 'database' && !failed) {
        setTimeout(() => {
          for (const key of ['albums', 'album']) void refetch(client, ['library', key]);
        }, ALBUMS_READY_MS);
      }
      break;
    }
  }
}

/** Our scripts fail with text meant for people, which myMPD wraps in technical detail. */
function notificationText(message: ServerMessage): string {
  const reason = /^Runtime error: (.+)$/s.exec(String(message.data?.msg ?? ''))?.[1];
  return message.facility === 'script' && reason ? reason : formatServerMessage(message);
}

function isProblem(severity: string | undefined): boolean {
  return ['emerg', 'alert', 'crit', 'error', 'warn'].includes(severity ?? '');
}
