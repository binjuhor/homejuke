import { type APIRequestContext, type FullConfig, request } from '@playwright/test';

export const account = { username: 'tester', password: 'test-password' };

/** Logs in once and shares the session, because the gateway limits login attempts. */
export default async function logIn(config: FullConfig): Promise<void> {
  const context = await request.newContext({ baseURL: config.projects[0]!.use.baseURL });
  const response = await context.post('/login', { form: account, maxRedirects: 0 });
  if (response.status() !== 303) throw new Error(`Test login failed: HTTP ${response.status()}`);
  await waitForPlayer(context);
  await context.storageState({ path: 'test-results/session.json' });
  await context.dispose();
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
