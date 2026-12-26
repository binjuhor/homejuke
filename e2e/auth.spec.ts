import { expect, test } from '@playwright/test';
import { account } from './log-in';

test.describe('without a session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('nothing in the app is served', async ({ request }) => {
    const page = await request.get('/app/', { maxRedirects: 0, headers: { 'Sec-Fetch-Mode': 'navigate' } });
    expect(page.status()).toBe(302);
    expect(page.headers().location).toBe('/login?next=app');
    for (const path of ['/app/index.html', '/app/icon.svg', '/app/assets/any.js', '/api/default', '/ws/default']) {
      expect((await request.get(path, { headers: { Accept: '*/*' } })).status(), path).toBe(401);
    }
  });

  test('login returns to the app, and logout ends the session', async ({ page }) => {
    await page.goto('/app/');
    await page.getByLabel('Username').fill(account.username);
    await page.getByLabel('Password').fill('wrong-password');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('alert')).toContainText('Wrong username');
    await page.getByLabel('Password').fill(account.password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/app\/$/);

    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login\?next=app$/);
    expect((await page.request.post('/api/default', { data: {} })).status()).toBe(401);
    await page.goBack();
    await expect(page).toHaveURL(/\/login/);
  });

  test('login never redirects to another site', async ({ request }) => {
    const target = encodeURIComponent('https://example.com');
    const response = await request.post(`/login?next=${target}`, { form: account, maxRedirects: 0 });
    expect(response.headers().location).toBe('/');
  });
});

test('classic myMPD still works at its own address', async ({ page }) => {
  await page.goto('/login');
  await expect(page).toHaveURL(/:\d+\/(#.*)?$/);
  await expect(page).toHaveTitle(/myMPD|Song/);
  // Added by the gateway's custom.js. Logging out from here must lead back here.
  const logOut = page.locator('#offcanvasMenu form[action="/logout"]');
  await expect(logOut).toBeAttached();
  await logOut.evaluate((form: HTMLFormElement) => form.submit());
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/:\d+\/(#.*)?$/);
});
