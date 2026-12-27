import { request as httpRequest } from 'node:http';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { guest, sessionOf } from './log-in';

const send = (request: APIRequestContext, body: unknown, headers: Record<string, string> = {}) =>
  request.post('/api/default', {
    data: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const call = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params });
const evil = { script: 'Evil', oldscript: '', order: 1, file: '', version: 0, arguments: [], content: 'return 1' };

/** Sends the path exactly as written, while browsers would tidy it up first. */
async function sendRaw(request: APIRequestContext, base: string, path: string, headers: object, body?: string) {
  const { cookies } = await request.storageState();
  const Cookie = cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const { hostname, port } = new URL(base);
  return new Promise<number | undefined>((resolve, reject) => {
    httpRequest({ hostname, port, path, method: body ? 'POST' : 'GET', headers: { Cookie, ...headers } }, (reply) => {
      reply.resume();
      resolve(reply.statusCode);
    })
      .on('error', reject)
      .end(body);
  });
}

test.describe('someone without admin rights', () => {
  test.use({ storageState: sessionOf(guest) });

  test('can’t change scripts or settings by calling the server directly', async ({ request }) => {
    const refused = [
      call('SCRIPT_SAVE', evil),
      call('SCRIPT_GET', { script: 'AskMe' }),
      call('SCRIPT_VAR_LIST', { offset: 0, limit: 10 }),
      call('TRIGGER_LIST', { offset: 0, limit: 10 }),
      call('TIMER_SAVE'),
      call('SETTINGS_SET'),
      call('CONNECTION_SAVE'),
      call('HOME_ICON_RM', { pos: 0 }),
      call('PLAYER_OPTIONS_SET', { random: false, name: 'Morning' }),
      call('SONG_RENAME', { uri: 'two.mp3', title: 'x', artist: 'x' }),
      call('SOMETHING_NEW'),
      { ...call('PLAYER_STATE'), method: 'INTERNAL_API_SCRIPTS_INIT' },
    ];
    for (const body of refused) expect((await send(request, body)).status(), body.method).toBe(403);
    expect((await send(request, call('PLAYER_STATE'))).status()).toBe(200);
  });

  test('can’t hide a forbidden call behind an allowed one', async ({ request }) => {
    const params = JSON.stringify(evil);
    const twice = `{"jsonrpc":"2.0","id":1,"method":"MYMPD_API_SCRIPT_SAVE","params":${params},"method":"MYMPD_API_PLAYER_STATE"}`;
    const reply = await (await send(request, twice)).json();
    expect(reply.result?.method ?? reply.method).not.toContain('SCRIPT');
    const list = await (await send(request, call('SCRIPT_LIST', { offset: 0, limit: 250, all: true }))).json();
    expect(list.result.data.map((script: { name: string }) => script.name)).not.toContain('Evil');
    for (const body of ['[]', 'null', '', 'not json', JSON.stringify([call('SCRIPT_SAVE', evil)])]) {
      expect((await send(request, body)).status(), body).toBe(400);
    }
  });

  test('can’t get around the checks with an unusual address', async ({ request, baseURL }) => {
    const json = { 'Content-Type': 'application/json' };
    const body = JSON.stringify(call('SCRIPT_SAVE', evil));
    const paths = [
      '/api/..',
      '/api/../default',
      '/api/..%2fdefault',
      '/api/%2e%2e%2fdefault',
      '/api/x%2f..%2f..%2fdefault',
      '/api/x%2f..%2f..%2fscript%2fdefault',
      '//api/..%2Fdefault',
      `${baseURL}/api/..`,
    ];
    paths.push('//api/default', '/api//default');
    for (const path of paths) expect(await sendRaw(request, baseURL!, path, json, body), path).toBe(400);
    expect(await sendRaw(request, baseURL!, '/api/default', json, body)).toBe(403);
    expect(await sendRaw(request, baseURL!, '/%61pi/default', json, body)).toBe(404);
    // Only for the program that runs the scripts.
    expect(await sendRaw(request, baseURL!, '/script-message', json, body)).toBe(404);
    const allowed = JSON.stringify(call('PLAYER_STATE'));
    expect(await sendRaw(request, baseURL!, '/api/default', json, allowed)).toBe(200);
  });

  test('can download songs, but no other files', async ({ request, playwright, baseURL }) => {
    const get = async (uri: string) => (await request.get(`/download?uri=${encodeURIComponent(uri)}`)).status();
    expect(await get('two.mp3')).toBe(200);
    const others = ['two.txt', '../accounts/accounts.json', '/music/two.mp3', 'Folder & Co', '', 'http://server:8080/health'];
    others.push('http://nct-proxy:5000/info?url=x', 'http://youtube-proxy:5000/stream?id=x/../info');
    for (const uri of others) expect(await get(uri), uri).toBe(404);
    const visitor = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    expect((await visitor.get('/download?uri=two.mp3')).status()).toBe(401);
    await visitor.dispose();
  });

  test('can’t upload songs', async ({ request, page, playwright, baseURL }) => {
    const song = { data: Buffer.from('x'), headers: { 'Content-Type': 'application/octet-stream' } };
    expect((await request.post('/upload?folder=&name=x.mp3', song)).status()).toBe(403);
    const visitor = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    expect((await visitor.post('/upload?folder=&name=x.mp3', song)).status()).toBe(401);
    await visitor.dispose();
    await page.goto('/app/#/library/folders');
    await expect(page.getByRole('button', { name: 'Play First Song now' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload music' })).toHaveCount(0);
  });

  test('sees no way to change the names of songs', async ({ page }) => {
    await page.goto('/app/#/song/two.mp3');
    await expect(page.getByRole('button', { name: 'Add Second Song to a playlist' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Edit the name/ })).toHaveCount(0);
  });

  test('runs scripts but sees no way to change them', async ({ page }) => {
    await page.goto('/app/#/scripts');
    await expect(page.getByRole('button', { name: 'Run AskMe' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit AskMe' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'New script' })).toHaveCount(0);
    for (const address of ['scripts/timers', 'scripts/variables', 'scripts/new', 'script/AskMe']) {
      await page.goto(`/app/#/${address}`);
      await expect(page.getByText('Only an administrator can do this.')).toBeVisible();
    }
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.getByText('Logged in as guest')).toBeVisible();
  });
});

test('a link on another site can’t run a script', async ({ page, request, baseURL }) => {
  const opened = await page.goto('/script/default/Widget?Greeting=x');
  expect(opened?.status()).toBe(403);
  // Without this header, as on plain HTTP, browsers still ask for a web page when a link is opened.
  expect((await request.get('/script/default/Widget', { headers: { Accept: 'text/html,*/*' } })).status()).toBe(403);
  const navigation = { 'Sec-Fetch-Mode': 'navigate' };
  for (const path of ['/script/x%2f..%2f..%2fa/Widget', '/script/../a/Widget']) {
    expect(await sendRaw(request, baseURL!, path, navigation), path).toBe(400);
  }
  expect(await sendRaw(request, baseURL!, '/%73cript/default/Widget', navigation)).toBe(404);
});

test('other sites can’t send calls in a form', async ({ request }) => {
  const reply = await send(request, call('PLAYER_STATE'), { 'Content-Type': 'text/plain' });
  expect(reply.status()).toBe(400);
});
