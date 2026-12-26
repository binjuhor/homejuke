import { PARTITION } from '../config';
import { clientId } from './client';

export interface SocketEvent {
  method: string;
  params?: unknown;
}

interface Handlers {
  onEvent: (event: SocketEvent) => void;
  /** Called on every connection, including reconnects. Events may have been missed. */
  onOpen: () => void;
  onClose: () => void;
  /** A connection attempt was refused, possibly because the session ended. */
  onRefused: () => void;
}

const PING_MS = 5_000;
const STALE_MS = 12_000;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;

/** Live updates from myMPD. Reconnects until the returned function is called. */
export function openSocket(handlers: Handlers): () => void {
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = RETRY_MIN_MS;
  let lastMessageAt = 0;
  let stopped = false;

  function connect(): void {
    clearTimeout(retryTimer);
    const url = new URL(`/ws/${PARTITION}`, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const current = new WebSocket(url);
    let opened = false;
    socket = current;
    lastMessageAt = Date.now();

    current.onopen = () => {
      opened = true;
      retryMs = RETRY_MIN_MS;
      lastMessageAt = Date.now();
      current.send(`id:${clientId}`);
      handlers.onOpen();
    };
    current.onmessage = ({ data }) => {
      lastMessageAt = Date.now();
      if (data === 'ok' || data === 'pong') return;
      try {
        handlers.onEvent(JSON.parse(String(data)) as SocketEvent);
      } catch (error) {
        console.error('Ignored an invalid live update', error);
      }
    };
    current.onclose = () => {
      if (stopped || socket !== current) return;
      socket = null;
      handlers.onClose();
      if (!opened) handlers.onRefused();
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    };
  }

  /** Phones drop connections silently while asleep, so silence means closed. */
  function check(): void {
    if (!socket) return;
    if (Date.now() - lastMessageAt > STALE_MS) {
      const stale = socket;
      socket = null;
      stale.close();
      handlers.onClose();
      connect();
    } else if (socket.readyState === WebSocket.OPEN) {
      socket.send('ping');
    }
  }

  function onVisible(): void {
    if (document.visibilityState !== 'visible') return;
    if (socket) check();
    else connect();
  }

  connect();
  const pingTimer = setInterval(check, PING_MS);
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    document.removeEventListener('visibilitychange', onVisible);
    socket?.close();
  };
}
