import { expect, type Page, test } from '@playwright/test';

const api = (page: Page, method: string, params: object = {}) =>
  page.request.post('/api/default', { data: { jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params } });
const field = (page: Page) => page.getByRole('textbox', { name: 'Add music by link' });
const rows = (page: Page) => page.getByRole('region', { name: 'Up next' }).getByRole('listitem');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

test.beforeEach(async ({ page }) => {
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'QUEUE_APPEND_URIS', { uris: ['two.mp3'], play: true });
  await page.goto('/app/');
  await expect(rows(page)).toHaveCount(1);
});

test('plays a YouTube link with its title, artist and cover', async ({ page }) => {
  await field(page).fill('https://youtu.be/dQw4w9WgXcQ?si=abc');
  await page.getByRole('button', { name: 'Play now' }).click();
  await expect(page.getByText('Downloading from YouTube')).toBeVisible();
  await expect(page.getByText('Added 1 song from YouTube.')).toBeVisible();
  await expect(heading(page)).toHaveText('Video dQw4w9WgXcQ');
  await expect(page.getByRole('region', { name: 'Now playing' })).toContainText('Test Channel');
  await expect(page.getByRole('region', { name: 'Now playing' }).locator('img')).toHaveJSProperty('naturalWidth', 64);
  await expect(field(page)).toHaveValue('');
});

test('adds to the queue without interrupting the music', async ({ page }) => {
  await field(page).fill('https://www.nhaccuatui.com/playlist/abc');
  await page.getByRole('button', { name: 'Add to queue' }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).last()).toContainText('Tết ccc');
  await expect(heading(page)).toHaveText('Second Song');
});

test('plays an NCT song when submitted with Enter', async ({ page }) => {
  await field(page).fill('https://www.nct.vn/song/abc');
  await field(page).press('Enter');
  await expect(heading(page)).toHaveText('First Song');
  await expect(rows(page)).toHaveCount(2);
});

test('explains links it cannot use and keeps them', async ({ page }) => {
  await field(page).fill('https://example.com/song/x');
  await page.getByRole('button', { name: 'Play now' }).click();
  await expect(page.getByText('Links from this site don’t work here.')).toBeVisible();

  await field(page).fill('https://www.nct.vn/song/missing');
  await page.getByRole('button', { name: 'Play now' }).click();
  await expect(page.getByText(/^This NhacCuaTui song is not available/)).toBeVisible();
  await expect(field(page)).toHaveValue('https://www.nct.vn/song/missing');

  await field(page).fill('https://youtu.be/unavailable');
  await page.getByRole('button', { name: 'Play now' }).click();
  await expect(page.getByText(/^YouTube download failed. .*Video unavailable/)).toBeVisible();
  await expect(heading(page)).toHaveText('Second Song');
});

test('offers only the services that are installed', async ({ page }) => {
  let installed = ['PlayYouTube', 'Other'];
  await page.route('**/api/default', async (route) => {
    if (!route.request().postData()?.includes('MYMPD_API_SCRIPT_LIST')) return route.fallback();
    const response = await route.fetch();
    const reply = await response.json();
    reply.result.data = installed.map((name) => ({ name, metadata: { order: 1, arguments: [] } }));
    await route.fulfill({ response, json: reply });
  });
  await page.reload();
  await expect(field(page)).toHaveAttribute('placeholder', 'Paste a YouTube link');
  await field(page).fill('https://www.nct.vn/song/abc');
  await page.getByRole('button', { name: 'Play now' }).click();
  await expect(page.getByText('Links from this site don’t work here.')).toBeVisible();

  installed = ['Other'];
  await page.reload();
  await expect(field(page)).toHaveCount(0);
});

// The page checks links too, so call the script the way an attacker would.
for (const link of [
  '$(touch /var/lib/mpd/music/youtube/pwned.mp3)',
  'https://youtu.be/abcdefghijk";touch /var/lib/mpd/music/youtube/pwned.mp3;"',
  '--exec=touch /var/lib/mpd/music/youtube/pwned.mp3',
]) {
  test(`the script refuses ${link.slice(0, 12)}…`, async ({ page }) => {
    await api(page, 'SCRIPT_EXECUTE', { script: 'PlayYouTube', arguments: { YoutubeLink: link } });
    await expect(page.getByText('This is not a link to a YouTube video.')).toBeVisible();
    await api(page, 'DATABASE_UPDATE', { uri: '' });
    await page.waitForTimeout(500);
    const found = await api(page, 'DATABASE_SEARCH', {
      offset: 0, limit: 5, expression: "((filename contains 'pwned'))", sort: 'Title', sortdesc: false, fields: ['Title'],
    });
    expect((await found.json()).result.data).toEqual([]);
  });
}
