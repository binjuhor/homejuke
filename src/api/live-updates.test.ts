import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvent, syncState } from './live-updates';
import { currentSongQuery, optionsQuery, playerStateQuery, queueQuery, withArrivalTime } from './queries';
import type { PlayerState } from './types';

const state: PlayerState = {
  state: 'play',
  volume: 50,
  elapsedTime: 10,
  totalTime: 100,
  currentSongId: 1,
  queueLength: 2,
  queueVersion: 5,
  lastError: '',
};

let client: QueryClient;
let invalidated: unknown[];

beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(playerStateQuery.queryKey, withArrivalTime(state));
  invalidated = [];
  vi.spyOn(client, 'invalidateQueries').mockImplementation(async (filters) => {
    invalidated.push(filters?.queryKey?.[0]);
  });
});

describe('applyEvent', () => {
  it('stores a new state without refetching when only the position changed', () => {
    applyEvent(client, { method: 'update_state', params: { ...state, elapsedTime: 60 } });
    expect(client.getQueryData(playerStateQuery.queryKey)?.elapsedTime).toBe(60);
    expect(invalidated).toEqual([]);
  });

  it('refetches the song, but not the queue, when the next song starts', async () => {
    applyEvent(client, { method: 'update_state', params: { ...state, currentSongId: 2 } });
    await vi.waitFor(() => expect(invalidated).toEqual([currentSongQuery.queryKey[0]]));
  });

  it('refetches the queue when its version changes', async () => {
    applyEvent(client, { method: 'update_queue', params: { ...state, queueVersion: 6 } });
    await vi.waitFor(() => expect(invalidated).toEqual([currentSongQuery.queryKey[0], queueQuery.queryKey[0]]));
  });

  it('changes only the volume, so progress does not jump', () => {
    const before = client.getQueryData(playerStateQuery.queryKey)!;
    applyEvent(client, { method: 'update_volume', params: { volume: 20 } });
    expect(client.getQueryData(playerStateQuery.queryKey)).toEqual({ ...before, volume: 20 });
  });

  it('beats an older reply that arrives later', async () => {
    let reply: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (reply = resolve)));
    const request = client.fetchQuery({ ...playerStateQuery, staleTime: 0 });
    await vi.waitFor(() => expect(client.isFetching()).toBe(1));
    applyEvent(client, { method: 'update_state', params: { ...state, state: 'pause' } });
    reply(new Response(JSON.stringify({ result: state })));
    await request;
    expect(client.getQueryData(playerStateQuery.queryKey)?.state).toBe('pause');
    vi.unstubAllGlobals();
  });

  it('notices a change whose event was lost', async () => {
    vi.setSystemTime(Date.now() + 1000);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ result: { ...state, state: 'pause' } })));
    await syncState(client);
    expect(client.getQueryData(playerStateQuery.queryKey)?.state).toBe('pause');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('leaves progress alone when nothing changed', async () => {
    const before = client.getQueryData(playerStateQuery.queryKey);
    vi.setSystemTime(Date.now() + 1000);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ result: state })));
    await syncState(client);
    expect(client.getQueryData(playerStateQuery.queryKey)).toBe(before);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('marks the player offline when MPD disconnects', () => {
    applyEvent(client, { method: 'mpd_disconnected' });
    expect(client.getQueryData(optionsQuery.queryKey)).toEqual({ mpdConnected: false });
  });

  it('ignores events it does not know', () => {
    expect(() => applyEvent(client, { method: 'something_new' })).not.toThrow();
  });
});
