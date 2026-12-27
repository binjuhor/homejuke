import { expect, type Page, test } from '@playwright/test';

const api = (page: Page, method: string, params: object = {}) =>
  page.request.post('/api/default', { data: { jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params } });
const main = (page: Page) => page.getByRole('main');
const queueLength = async (page: Page) => (await (await api(page, 'PLAYER_STATE')).json()).result.queueLength;
const NCT = 'http://nct-proxy:5000/stream?url=abc';

test.beforeEach(async ({ page }) => {
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'PLAYLIST_RM', { plists: ['Favourites'] });
  await api(page, 'PLAYLIST_RM', { plists: ['Evening & co'] });
  await api(page, 'PLAYLIST_RM', { plists: ['Night / 50%'] });
});

test('searches tags and file names, and survives quotes and backslashes', async ({ page }) => {
  await page.goto('/app/#/search');
  const field = page.getByRole('searchbox');
  await field.fill('hát');
  await expect(main(page).getByRole('button', { name: 'Play Bài hát thứ ba now' })).toBeVisible();
  await field.fill('three.mp3');
  await expect(main(page).getByRole('button', { name: 'Play Bài hát thứ ba now' })).toBeVisible();
  await field.fill("it's");
  await expect(main(page).getByRole('button', { name: 'Play It\'s "quoted" now' })).toHaveCount(1);
  await field.fill('\\');
  await expect(page.getByText('No songs match “\\”.')).toBeVisible();
  await field.fill("') OR (");
  await expect(page.getByText('No songs match')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await field.fill('second');
  await expect(main(page).getByRole('button', { name: 'Play Second Song now' })).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue('second');
  await main(page).getByRole('button', { name: 'Add Second Song to the queue' }).click();
  await expect(page.getByText('Added Second Song to the queue')).toBeVisible();
  expect(await queueLength(page)).toBe(1);
});

test('browses albums, artists and folders', async ({ page }) => {
  await page.goto('/app/#/library/albums');
  await main(page).getByRole('link', { name: /Other Album/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Other Album');
  await main(page).getByRole('button', { name: 'Add to queue', exact: true }).click();
  await expect(page.getByText('Added to the queue')).toBeVisible();
  expect(await queueLength(page)).toBe(1);

  await page.goto('/app/#/library/artists');
  await main(page).getByRole('link', { name: 'Alice' }).click();
  await expect(main(page).getByRole('link', { name: /Test Album/ })).toHaveCount(1);
  await expect(main(page).getByRole('button', { name: 'Play First Song now' })).toBeVisible();

  await page.goto('/app/#/library/folders');
  await main(page).getByRole('link', { name: 'Folder & Co' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Folder & Co');
  await main(page).getByRole('button', { name: 'Play now', exact: true }).click();
  await expect.poll(() => queueLength(page)).toBe(2);
  await page.goBack();
  await expect(main(page).getByRole('button', { name: 'Play First Song now' })).toBeVisible();
});

test('keeps favourites, including NCT songs', async ({ page }) => {
  await api(page, 'QUEUE_APPEND_URIS', { uris: [NCT], play: true });
  await page.goto('/app/');
  await main(page).getByRole('button', { name: /to favourites$/ }).click();
  await expect(main(page).getByRole('button', { name: /from favourites$/ })).toBeVisible();

  await page.goto('/app/#/library/folders');
  await main(page).getByRole('button', { name: 'Add First Song to favourites' }).click();
  await main(page).getByRole('button', { name: 'Add Second Song to favourites' }).click();
  await expect(main(page).getByRole('button', { name: /from favourites$/ })).toHaveCount(2);

  await page.goto('/app/#/playlist/Favourites');
  await expect(main(page).getByRole('listitem')).toHaveCount(3);
  await main(page).getByRole('button', { name: 'Remove First Song from favourites' }).click();
  await expect(main(page).getByRole('listitem')).toHaveCount(2);
  await expect(main(page).getByRole('button', { name: 'Play Second Song now' })).toBeVisible();
});

test('creates, fills, renames and deletes a playlist', async ({ page }) => {
  await page.goto('/app/#/library/folders');
  await main(page).getByRole('button', { name: 'Add First Song to a playlist' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').selectOption({ label: 'New playlist…' });
  await dialog.getByRole('textbox').fill('Evening & co');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('Added First Song to “Evening & co”')).toBeVisible();
  await main(page).getByRole('button', { name: 'Add Second Song to a playlist' }).click();
  await dialog.getByRole('combobox').selectOption({ label: 'Evening & co' });
  await dialog.getByRole('button', { name: 'Add' }).click();

  await page.goto('/app/#/library/playlists');
  await main(page).getByRole('link', { name: 'Evening & co' }).click();
  await expect(main(page).getByRole('listitem')).toHaveCount(2);
  await main(page).getByRole('button', { name: 'Remove First Song from the playlist' }).click();
  await expect(main(page).getByRole('listitem')).toHaveCount(1);
  await expect(main(page).getByRole('button', { name: 'Play Second Song now' })).toBeVisible();

  await main(page).getByRole('button', { name: 'Rename' }).click();
  await dialog.getByRole('textbox').fill('Late evening');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Late evening');
  await main(page).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library');
  await expect(main(page).getByRole('link', { name: 'Late evening' })).toHaveCount(0);
});

test('offers to retry when the library cannot be loaded', async ({ page }) => {
  await page.route('**/api/default', (route) =>
    route.request().postData()?.includes('ALBUM_LIST') ? route.abort() : route.continue(),
  );
  await page.goto('/app/#/library/albums');
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 });
  await page.unroute('**/api/default');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(main(page).getByRole('link', { name: /Other Album/ })).toBeVisible();
});

test('never removes the wrong song from an outdated playlist', async ({ page }) => {
  await api(page, 'PLAYLIST_CONTENT_APPEND_URIS', { plist: 'Evening & co', uris: ['one.mp3', 'two.mp3', 'three.mp3'] });
  // Without live events, the page doesn't learn about changes made elsewhere.
  await page.routeWebSocket('**/ws/**', () => {});
  await page.goto('/app/#/playlist/Evening%20%26%20co');
  await expect(main(page).getByRole('listitem')).toHaveCount(3);
  // The page refreshes once more when its socket opens.
  await page.waitForLoadState('networkidle');
  await api(page, 'PLAYLIST_CONTENT_RM_POSITIONS', { plist: 'Evening & co', positions: [0] });
  const removeSecond = main(page).getByRole('button', { name: 'Remove Second Song from the playlist' });
  await removeSecond.click();
  await expect(page.getByText('The playlist changed on another device')).toBeVisible();
  await expect(main(page).getByRole('listitem')).toHaveCount(2);
  await removeSecond.click();
  await expect(main(page).getByRole('listitem')).toHaveCount(1);
  await expect(main(page).getByRole('button', { name: 'Play Bài hát thứ ba now' })).toBeVisible();
});

test('follows the address when it changes without typing', async ({ page }) => {
  await page.goto('/app/#/search/second');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Search' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/#\/search$/);
});

test('returns to the same place in a list with the back button', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await page.goto('/app/#/library/albums');
  const last = main(page).getByRole('link', { name: /Test Album/ }).last();
  await last.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(50);
  await last.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Test Album');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  await expect(last).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 20);
});

test('remembers a running link while visiting other pages', async ({ page }) => {
  await page.goto('/app/');
  const field = page.getByRole('textbox', { name: 'Add music by link' });
  await field.fill('https://www.nct.vn/song/missing');
  await page.getByRole('button', { name: 'Play now' }).click();
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByText(/^This NhacCuaTui song is not available/)).toBeVisible();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(field).toHaveValue('https://www.nct.vn/song/missing');
});
