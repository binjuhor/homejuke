import { LOGIN_URL, PARTITION } from '../config';
import { t } from '../i18n';
import type { Methods, ServerMessage } from './types';

export class ApiError extends Error {
  override name = 'ApiError';
}

/** Identifies this browser tab, so myMPD can send script replies back to it. */
export const clientId = Math.floor(Math.random() * 900_000) + 100_000;
let requestId = 0;

export function formatServerMessage({ message, data }: ServerMessage): string {
  return message.replace(/%\{(\w+)\}/g, (placeholder, key: string) => {
    const value = data?.[key];
    return value === undefined ? placeholder : String(value);
  });
}

export function goToLogin(): void {
  window.location.assign(LOGIN_URL);
}

type Args<M extends keyof Methods> = Methods[M]['params'] extends Record<string, never>
  ? [params?: undefined]
  : [params: Methods[M]['params']];

export async function call<M extends keyof Methods>(method: M, ...[params]: Args<M>): Promise<Methods[M]['result']> {
  requestId = (requestId + 1) % 1000;
  let response: Response;
  try {
    response = await fetch(`/api/${PARTITION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: clientId * 1000 + requestId,
        method: `MYMPD_API_${method}`,
        params: params ?? {},
      }),
    });
  } catch {
    throw new ApiError(t.errors.unreachable);
  }
  if (response.status === 401) {
    goToLogin();
    throw new ApiError(t.errors.sessionEnded);
  }
  if (response.status === 403) {
    throw new ApiError(t.errors.adminOnly);
  }
  if (!response.ok) {
    throw new ApiError(t.errors.http(response.status));
  }
  // myMPD reports failures with HTTP 200 and an "error" object.
  const body = (await response.json()) as { result?: Methods[M]['result']; error?: ServerMessage };
  if (body.error) {
    throw new ApiError(formatServerMessage(body.error));
  }
  if (body.result === undefined) {
    throw new ApiError(t.errors.invalidResponse);
  }
  return body.result;
}
