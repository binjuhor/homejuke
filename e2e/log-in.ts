import { type APIRequestContext, type FullConfig, request } from '@playwright/test';

export const account = { username: 'tester', password: 'test-password' };
/** Has no admin rights. */
export const guest = { username: 'guest', password: 'test-password' };

/** Free to log out everywhere, since no other test uses it. */
export const leaver = { username: 'leaver', password: 'test-password' };

const OUTPUT = process.env.HOMEJUKE_E2E_OUTPUT ?? 'test-results';
export const sessionOf = ({ username }: { username: string }) => `${OUTPUT}/session-${username}.json`;

/** Logs in once and shares the sessions, because the gateway limits login attempts. */
export default async function logIn(config: FullConfig): Promise<void> {
  for (const person of [account, guest]) {
    const context = await request.newContext({ baseURL: config.projects[0]!.use.baseURL });
    const response = await context.post('/login', { form: person, maxRedirects: 0 });
    if (response.status() !== 303) throw new Error(`Test login failed: HTTP ${response.status()}`);
    await waitForPlayer(context);
    await context.storageState({ path: sessionOf(person) });
    await context.dispose();
  }
}

/** A stack that has just started accepts logins before its player is connected. */
async function waitForPlayer(context: APIRequestContext): Promise<void> {
  const data = { jsonrpc: '2.0', id: 1, method: 'MYMPD_API_SETTINGS_GET', params: {} };
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await context.post('/api/default', { data });
    if (response.ok() && (await response.json()).result?.partition?.mpdConnected) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('The test stack has no connection to MPD');
}
