import { expect, type Page, test } from '@playwright/test';

async function api(page: Page, method: string, params: object = {}): Promise<{ result: any; error?: any }> {
  const response = await page.request.post('/api/default', {
    data: { jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params },
  });
  return response.json();
}
const playerState = async (page: Page) => (await api(page, 'PLAYER_STATE')).result;
const queueRows = (page: Page) => page.getByRole('region', { name: 'Up next' }).getByRole('listitem');
const bar = (page: Page) => page.getByRole('region', { name: 'Player' });

test.beforeEach(async ({ page }) => {
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'PLAYER_OPTIONS_SET', { random: false, repeat: false, single: '0', consume: '0' });
  await api(page, 'PLAYER_VOLUME_SET', { volume: 50 });
  await api(page, 'QUEUE_APPEND_URIS', {
    uris: ['one.mp3', 'two.mp3', 'three.mp3', 'untagged.mp3'],
    play: true,
  });
  await page.goto('/app/');
  await expect(queueRows(page)).toHaveCount(4);
});

test('shows the current song and loads nothing from other hosts', async ({ page, baseURL }) => {
  const problems: string[] = [];
  page.on('request', (request) => {
    if (!/^(data|blob):/.test(request.url()) && new URL(request.url()).host !== new URL(baseURL!).host)
      problems.push(request.url());
  });
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('First Song');
  await expect(page).toHaveTitle('First Song · Alice · HomeJuke');
  await expect(queueRows(page).nth(2)).toContainText('Bài hát thứ ba');
  // Tabs are too narrow for long titles, so they move along.
  await expect(page).toHaveTitle(/^Song · Alice · HomeJuke · First/);
  await expect(queueRows(page).nth(3)).toContainText('untagged.mp3');
  expect(problems).toEqual([]);
});

test('the logo leads to the home page', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('link', { name: 'HomeJuke' }).click();
  await expect(page.getByRole('region', { name: 'Up next' })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/#\/$/);
});

test('pauses, resumes and skips', async ({ page }) => {
  await bar(page).getByRole('button', { name: 'Pause' }).click();
  await expect.poll(async () => (await playerState(page)).state).toBe('pause');
  await bar(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).state).toBe('play');
  await bar(page).getByRole('button', { name: 'Next song' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Second Song');
  await bar(page).getByRole('button', { name: 'Previous song' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('First Song');
});

test('dragging the seek bar sends one request', async ({ page }) => {
  let seeks = 0;
  page.on('request', (request) => {
    if (request.postData()?.includes('SEEK_CURRENT')) seeks++;
  });
  const slider = page.getByRole('slider', { name: 'Seek' });
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 10, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, y, { steps: 8 });
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 8 });
  expect(seeks).toBe(0);
  await page.mouse.up();
  await expect.poll(async () => (await playerState(page)).elapsedTime).toBeGreaterThan(80);
  expect(seeks).toBe(1);
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(80);
  const before = Number(await slider.inputValue());
  await expect.poll(async () => Number(await slider.inputValue()), { timeout: 4000 }).toBeGreaterThan(before);
});

test('holding an arrow key on the seek bar sends one request', async ({ page }) => {
  let seeks = 0;
  page.on('request', (request) => {
    if (request.postData()?.includes('SEEK_CURRENT')) seeks++;
  });
  await page.getByRole('slider', { name: 'Seek' }).focus();
  for (let i = 0; i < 15; i++) await page.keyboard.down('ArrowRight');
  expect(seeks).toBe(0);
  await page.keyboard.up('ArrowRight');
  await expect.poll(async () => (await playerState(page)).elapsedTime).toBeGreaterThanOrEqual(15);
  expect(seeks).toBe(1);
});

test('loads long queues in pages, and stops after a failure', async ({ page }) => {
  const uris = Array.from({ length: 146 }, (_, i) => (i % 2 ? 'one.mp3' : 'two.mp3'));
  let failing = true;
  let pageRequests = 0;
  await page.route('**/api/default', async (route) => {
    if (!route.request().postData()?.includes('"offset":100')) return route.fallback();
    pageRequests++;
    if (failing) await route.fulfill({ json: { error: { message: 'MPD disconnected' } } });
    else await route.fallback();
  });
  await api(page, 'QUEUE_APPEND_URIS', { uris, play: false });
  await expect(page.getByText('150 songs')).toBeVisible();
  await expect(queueRows(page)).toHaveCount(100);
  await queueRows(page).last().scrollIntoViewIfNeeded();
  const retry = page.getByRole('button', { name: 'Couldn’t load more' });
  await expect(retry).toBeVisible();
  await page.waitForTimeout(500);
  expect(pageRequests).toBe(1);
  failing = false;
  await retry.click();
  await expect(queueRows(page)).toHaveCount(150);
});

test('returning the seek bar to where it was does not freeze it', async ({ page }) => {
  const slider = page.getByRole('slider', { name: 'Seek' });
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 7, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, y, { steps: 4 });
  await page.mouse.move(box.x + 7, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Number(await slider.inputValue()), { timeout: 5000 }).toBeGreaterThan(2);
});

test('volume changes reach the server without flooding it', async ({ page }) => {
  let requests = 0;
  page.on('request', (request) => {
    if (request.postData()?.includes('VOLUME_SET')) requests++;
  });
  const slider = bar(page).getByRole('slider', { name: 'Volume' });
  await slider.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await playerState(page)).volume).toBe(70);
  expect(requests).toBeLessThan(12);
  await bar(page).getByRole('button', { name: 'Mute' }).click();
  await expect.poll(async () => (await playerState(page)).volume).toBe(0);
  await bar(page).getByRole('button', { name: 'Unmute' }).click();
  await expect.poll(async () => (await playerState(page)).volume).toBe(70);
});

test('random and repeat follow the server', async ({ page }) => {
  await bar(page).getByRole('button', { name: 'Play in random order' }).click();
  await expect(bar(page).getByRole('button', { name: 'Play in random order' })).toHaveAttribute('aria-pressed', 'true');
  await bar(page).getByRole('button', { name: 'Repeat: off' }).click();
  await bar(page).getByRole('button', { name: 'Repeat: whole queue' }).click();
  await bar(page).getByRole('button', { name: 'Repeat: this song' }).click();
  await expect(bar(page).getByRole('button', { name: 'Repeat: off' })).toBeVisible();
});

test('two browsers stay in sync', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('/app/');
  await expect(queueRows(other)).toHaveCount(4);
  await page.getByRole('button', { name: 'Remove Second Song from the queue' }).click();
  await expect(queueRows(other)).toHaveCount(3, { timeout: 1500 });
  await page.getByRole('button', { name: /^Play Bài hát thứ ba (?!next)/ }).click();
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('Bài hát thứ ba', { timeout: 1500 });
  await api(page, 'PLAYER_VOLUME_SET', { volume: 33 });
  await expect(bar(other).getByRole('slider', { name: 'Volume' })).toHaveValue('33', { timeout: 1500 });
});

test('reorders by mouse and by keyboard', async ({ page }) => {
  const titles = async () => {
    const { result } = await api(page, 'QUEUE_SEARCH', {
      offset: 0, limit: 10, sort: 'Priority', sortdesc: false, expression: '', fields: ['Title'],
    });
    return result.data.map((song: { Title: string }) => song.Title);
  };
  const handle = page.getByRole('button', { name: 'Move untagged.mp3', exact: true });
  const target = page.getByRole('button', { name: 'Move Second Song', exact: true });
  await handle.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 15, { steps: 12 });
  await page.mouse.up();
  await expect.poll(titles).toEqual(['First Song', 'untagged.mp3', 'Second Song', 'Bài hát thứ ba']);

  // The server is quicker than the page, whose rows still slide into place.
  await expect(queueRows(page).nth(1)).toContainText('untagged.mp3');
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);

  const announced = page.getByRole('status').filter({ hasText: 'untagged.mp3' });
  await handle.focus();
  await page.keyboard.press('Space');
  await expect(announced).toContainText('position 2');
  await page.waitForTimeout(150);
  await page.keyboard.press('ArrowDown');
  await expect(announced).toContainText('position 3');
  await page.waitForTimeout(300);
  await page.keyboard.press('Space');
  await expect.poll(titles).toEqual(['First Song', 'Second Song', 'untagged.mp3', 'Bài hát thứ ba']);

  await page.getByRole('button', { name: 'Play Bài hát thứ ba next' }).click();
  await expect.poll(titles).toEqual(['First Song', 'Bài hát thứ ba', 'Second Song', 'untagged.mp3']);
});

test('saves and clears the queue', async ({ page }) => {
  const name = `e2e ${Date.now()}`;
  await page.getByRole('button', { name: 'Save as playlist' }).click();
  await page.getByLabel('Playlist name').fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Saved “${name}”`)).toBeVisible();

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(queueRows(page)).toHaveCount(4);
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByText('The queue is empty')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nothing playing');
});

test('says why a song cannot be played', async ({ page }) => {
  await api(page, 'QUEUE_APPEND_URIS', { uris: ['http://127.0.0.1:1/broken.mp3'], play: false });
  await page.getByRole('button', { name: 'Play http://127.0.0.1:1/broken.mp3', exact: true }).click();
  await expect(page.getByText(/Failed to decode/)).toBeVisible({ timeout: 3000 });
});

test('shows server errors', async ({ page }) => {
  await page.route('**/api/default', async (route) => {
    if (!route.request().postData()?.includes('PLAYER_NEXT')) return route.fallback();
    await route.fulfill({ json: { error: { message: 'MPD error: %{msg}', data: { msg: 'broken' } } } });
  });
  await bar(page).getByRole('button', { name: 'Next song' }).click();
  await expect(page.getByText('MPD error: broken')).toBeVisible();
});

for (const [name, viewport] of Object.entries({
  phone: { width: 360, height: 740 },
  desktop: { width: 1280, height: 900 },
})) {
  test(`fits on a ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/${name}-light.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(300); // colour transitions
    await page.screenshot({ path: `test-results/${name}-dark.png` });
  });
}
