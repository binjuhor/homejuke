import { expect, test } from '@playwright/test';
import { withoutMympd } from './api';
import { account, leaver } from './log-in';

test.describe('without a session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('nothing in the app is served', async ({ request }) => {
    const page = await request.get('/app/', { maxRedirects: 0, headers: { 'Sec-Fetch-Mode': 'navigate' } });
    expect(page.status()).toBe(302);
    expect(page.headers().location).toBe('/login?next=app');
    for (const path of ['/app/index.html', '/app/manifest.webmanifest', '/app/assets/any.js', '/api/default', '/ws/default']) {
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
    await page.getByRole('button', { name: 'Log out', exact: true }).click();
    await expect(page).toHaveURL(/\/login\?next=app$/);
    expect((await page.request.post('/api/default', { data: {} })).status()).toBe(401);
    await page.goBack();
    await expect(page).toHaveURL(/\/login/);
  });

  test('login never redirects to another site', async ({ request }) => {
    const target = encodeURIComponent('https://example.com');
    const response = await request.post(`/login?next=${target}`, { form: account, maxRedirects: 0 });
    expect(response.headers().location).toBe('/app/');
  });
});

test.describe('sessions', () => {
  // The login limit counts per address, and a proxy on this machine may tell the address.
  const from = (address: string) => ({ extraHTTPHeaders: { 'X-Real-IP': address }, storageState: { cookies: [], origins: [] } });

  test('a copied session ends with logout, and so do its live updates', async ({ browser, baseURL }) => {
    const mine = await browser.newContext({ baseURL, ...from('10.0.0.1') });
    await mine.request.post('/login', { form: leaver });
    const copy = await browser.newContext({ baseURL, ...from('10.0.0.1'), storageState: await mine.storageState() });
    const page = await copy.newPage();
    await page.goto('/app/');
    await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible();
    const closed = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const socket = new WebSocket(`ws://${location.host}/ws/default`);
          socket.onopen = () => socket.send('id:1');
          socket.onmessage = ({ data }) => data === 'ok' && document.body.setAttribute('data-live', '');
          socket.onclose = () => resolve('closed');
          // Keeps the connection busy, which must not delay the end.
          setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('ping'), 900);
        }),
    ).catch(() => 'closed'); // The app itself may already have moved on to the login page.
    await expect(page.locator('body[data-live]')).toBeAttached();
    await mine.request.post('/logout');
    const loggedOut = Date.now();
    expect((await copy.request.get('/me')).status()).toBe(401);
    expect(await closed).toBe('closed');
    expect(Date.now() - loggedOut).toBeLessThan(7_000);
    await expect(page).toHaveURL(/\/login/, { timeout: 12_000 });
    await mine.close();
    await copy.close();
  });

  test('logging out everywhere ends every session', async ({ browser, baseURL }) => {
    const devices = await Promise.all([1, 2].map(() => browser.newContext({ baseURL, ...from('10.0.0.2') })));
    for (const device of devices) await device.request.post('/login', { form: leaver });
    const [phone, laptop] = devices as [(typeof devices)[0], (typeof devices)[0]];
    const page = await phone.newPage();
    await page.goto('/app/');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('button', { name: 'Log out on all devices' }).click();
    await expect(page).toHaveURL(/\/login/);
    expect((await laptop.request.get('/me')).status()).toBe(401);
    await laptop.request.post('/login', { form: leaver });
    expect((await laptop.request.get('/me')).status()).toBe(200);
    for (const device of devices) await device.close();
  });

  test('other services on the same server can’t use a session', async ({ browser, baseURL }) => {
    const mine = await browser.newContext({ baseURL, ...from('10.0.0.4') });
    await mine.request.post('/login', { form: leaver });
    const headers = { Origin: baseURL!.replace(/\d+$/, '9999') };
    expect((await mine.request.post('/logout?all=1', { headers })).status()).toBe(403);
    expect((await mine.request.get('/ws/default', { headers: { ...headers, Upgrade: 'websocket' } })).status()).toBe(403);
    expect((await mine.request.get('/me')).status()).toBe(200);
    await mine.close();
  });

  test('limits login attempts', async ({ playwright, baseURL }) => {
    const request = await playwright.request.newContext({ baseURL, ...from('10.0.0.3') });
    const attempts = Array.from({ length: 9 }, () =>
      request.post('/login', { form: { username: 'tester', password: 'wrong' }, maxRedirects: 0 }),
    );
    const answers = (await Promise.all(attempts)).map((answer) => answer.status());
    expect(answers.filter((status) => status === 429).length).toBeGreaterThanOrEqual(2);
    expect(answers.filter((status) => status === 401).length).toBeGreaterThanOrEqual(5);
    await request.dispose();
  });
});

test('phones can load what they need to install the app', async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const reply = await request.get('/app/icons/manifest.webmanifest');
  expect(reply.headers()['content-type']).toContain('json');
  const { icons, start_url: start } = await reply.json();
  expect(start).toBe('/app/');
  for (const { src } of icons) expect((await request.get(`/app/icons/${src}`)).status(), src).toBe(200);
  await request.dispose();
});

test('classic myMPD still works at its own address', async ({ page }) => {
  test.skip(withoutMympd, 'There is no myMPD here');
  await page.goto('/?classic=1');
  await expect(page).toHaveTitle(/myMPD|Song/);
  await page.reload();
  await expect(page).toHaveURL(/\/\?classic=1(#.*)?$/);
  await page.goto('/?action=clickStop');
  await expect(page).toHaveTitle(/myMPD|Song/);
  // Added by the gateway's custom.js. Logging out from here must lead back here.
  const logOut = page.locator('#offcanvasMenu form[action^="/logout"]');
  await expect(logOut).toHaveAttribute('action', '/logout?next=classic');
  await page.context().clearCookies();
  await page.goto('/login?next=classic');
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/\?classic=1(#.*)?$/);
});
