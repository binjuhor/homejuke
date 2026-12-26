import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOGIN_URL } from '../config';
import { ApiError, call, formatServerMessage } from './client';

const assign = vi.fn();

function respond(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { ...window.location, assign });
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  assign.mockReset();
});

describe('call', () => {
  it('sends a JSON-RPC request and returns the result', async () => {
    const fetchMock = respond(200, { result: { ok: 1 } });
    await expect(call('PLAYER_SEEK_CURRENT', { seek: 5, relative: false })).resolves.toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/default');
    expect(JSON.parse(init.body as string)).toMatchObject({
      jsonrpc: '2.0',
      method: 'MYMPD_API_PLAYER_SEEK_CURRENT',
      params: { seek: 5, relative: false },
    });
  });

  it('rejects an error that arrives with HTTP 200', async () => {
    respond(200, { error: { message: 'MPD error: %{msg}', data: { msg: 'Not seekable' } } });
    await expect(call('PLAYER_NEXT')).rejects.toThrow(new ApiError('MPD error: Not seekable'));
    expect(assign).not.toHaveBeenCalled();
  });

  it('goes to the login page when the session has ended', async () => {
    respond(401, {});
    await expect(call('PLAYER_NEXT')).rejects.toThrow(ApiError);
    expect(assign).toHaveBeenCalledWith(LOGIN_URL);
  });

  it('does not treat a server failure as a logout', async () => {
    respond(500, {});
    await expect(call('PLAYER_NEXT')).rejects.toThrow('500');
    expect(assign).not.toHaveBeenCalled();
  });
});

it('keeps placeholders that have no data', () => {
  expect(formatServerMessage({ message: '%{a} %{b}', data: { a: 1 } })).toBe('1 %{b}');
});
