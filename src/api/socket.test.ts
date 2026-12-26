import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSocket } from './socket';

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor(public url: URL) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

const latest = () => FakeSocket.all.at(-1)!;
const handlers = { onEvent: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onRefused: vi.fn() };
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
  vi.clearAllMocks();
  stop = openSocket(handlers);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('openSocket', () => {
  it('introduces itself and passes on events but not keep-alive replies', () => {
    latest().open();
    expect(latest().sent[0]).toMatch(/^id:\d{6}$/);
    latest().onmessage!({ data: 'ok' });
    latest().onmessage!({ data: 'pong' });
    latest().onmessage!({ data: '{"method":"welcome"}' });
    expect(handlers.onEvent.mock.calls).toEqual([[{ method: 'welcome' }]]);
  });

  it('survives an invalid message', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    latest().open();
    expect(() => latest().onmessage!({ data: '{' })).not.toThrow();
  });

  it('reconnects after a drop and reports each connection', () => {
    latest().open();
    latest().close();
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(handlers.onRefused).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(FakeSocket.all).toHaveLength(2);
    latest().open();
    expect(handlers.onOpen).toHaveBeenCalledTimes(2);
  });

  it('waits longer after each refused attempt', () => {
    latest().close();
    expect(handlers.onRefused).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    latest().close();
    vi.advanceTimersByTime(250);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(250);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('replaces a connection that has gone silent', () => {
    latest().open();
    vi.advanceTimersByTime(15_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it('does not reconnect once stopped', () => {
    latest().open();
    stop();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
