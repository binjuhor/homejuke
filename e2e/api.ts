import type { Page } from '@playwright/test';

/** Calls myMPD directly, with the session of the page. */
export const api = async (page: Page, method: string, params: object = {}) => {
  const data = { jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params };
  return (await (await page.request.post('/api/default', { data })).json()) as { result?: any; error?: any };
};

/** Whether the server under test does everything itself. */
export const withoutMympd = process.env.HOMEJUKE_E2E_WITHOUT_MYMPD !== undefined;
