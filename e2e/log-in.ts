import { request, type FullConfig } from '@playwright/test';

export const account = { username: 'tester', password: 'test-password' };

/** Logs in once and shares the session, because the gateway limits login attempts. */
export default async function logIn(config: FullConfig): Promise<void> {
  const context = await request.newContext({ baseURL: config.projects[0]!.use.baseURL });
  const response = await context.post('/login', { form: account, maxRedirects: 0 });
  if (response.status() !== 303) throw new Error(`Test login failed: HTTP ${response.status()}`);
  await context.storageState({ path: 'test-results/session.json' });
  await context.dispose();
}
