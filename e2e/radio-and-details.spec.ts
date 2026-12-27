import { expect, test } from '@playwright/test';
import { api } from './api';

const STREAM = 'http://nct-proxy:5000/radio';
const station = (Name: string, StreamUri: string) => ({
  Name, StreamUri, Image: '', Homepage: 'https://example.com/', Country: 'Vietnam', Region: '', Description: '',
  Codec: 'MP3', Bitrate: 128, Genres: ['Jazz'], Languages: [], Type: 'webradiodb',
});

test.beforeEach(async ({ page }) => {
  const favourites = await api(page, 'WEBRADIO_FAVORITE_SEARCH', { offset: 0, limit: 100, expression: '', sort: 'Name', sortdesc: false });
  const names = favourites.result.data.map((entry: { Name: string }) => entry.Name);
  if (names.length > 0) await api(page, 'WEBRADIO_FAVORITE_RM', { names });
  for (const plist of ['By Alice', 'Fresh']) await api(page, 'PLAYLIST_RM', { plists: [plist] });
  await api(page, 'QUEUE_CLEAR');
});

test('adds, plays, edits and removes a radio station', async ({ page }) => {
  await page.goto('/app/#/radio');
  await page.getByRole('button', { name: 'Add station' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Rain FM');
  await dialog.getByLabel('Stream address').fill(STREAM);
  await dialog.getByLabel('Genres').fill('Ambient, Rain');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Ambient, Rain')).toBeVisible();

  await page.getByRole('button', { name: 'Play Rain FM now' }).click();
  await expect.poll(async () => (await api(page, 'PLAYER_CURRENT_SONG')).result.uri).toBe(STREAM);

  await page.getByRole('button', { name: 'Edit Rain FM' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Storm FM');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Play Storm FM now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play Rain FM now' })).toHaveCount(0);

  // Never replaces another station.
  await page.getByRole('button', { name: 'Add station' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Storm FM');
  await dialog.getByLabel('Stream address').fill('http://example.com/other');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already have a station');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Remove Storm FM from favourites' }).click();
  await expect(page.getByText('No stations yet.')).toBeVisible();
});

test('finds stations in the directory', async ({ page }) => {
  // The real directory needs an internet connection.
  await page.route('**/api/default', async (route) => {
    const { method, id, params } = route.request().postDataJSON();
    if (method !== 'MYMPD_API_WEBRADIODB_SEARCH') return route.fallback();
    const all = [station('Blue Note', 'http://example.com/blue'), station('News Now', 'http://example.com/news')];
    const data = params.expression.includes('blue') ? all.slice(0, 1) : params.expression ? [] : all;
    const result = { method, data, offset: 0, returnedEntities: data.length, totalEntities: data.length };
    return route.fulfill({ json: { jsonrpc: '2.0', id, result } });
  });
  await page.goto('/app/#/radio/find');
  await expect(page.getByText('News Now')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search stations' }).fill('blue');
  await expect(page.getByText('News Now')).toHaveCount(0);
  await expect(page.getByText('Jazz · Vietnam · MP3 128 kbit/s')).toBeVisible();
  await page.getByRole('button', { name: 'Add Blue Note to favourites' }).click();
  await expect(page.getByRole('button', { name: 'Remove Blue Note from favourites' })).toBeVisible();
  await page.getByRole('link', { name: 'My stations' }).click();
  await expect(page.getByRole('button', { name: 'Play Blue Note now' })).toBeVisible();
});

test('creates and changes a smart playlist', async ({ page }) => {
  await page.goto('/app/#/library/playlists');
  await page.getByRole('button', { name: 'New smart playlist' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('By Alice');
  await dialog.getByLabel('Look in').selectOption('Artist');
  await dialog.getByLabel('Contains').fill('Alice');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('link', { name: 'By Alice' }).click();
  await expect(page.getByRole('button', { name: 'Play First Song now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play Second Song now' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit rules' }).click();
  await expect(dialog.getByLabel('Contains')).toHaveValue('Alice');
  await dialog.getByLabel('Contains').fill('Bob');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Play Second Song now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play First Song now' })).toHaveCount(0);
  expect((await api(page, 'SMARTPLS_GET', { plist: 'By Alice' })).result).toMatchObject({
    type: 'search', expression: "((Artist contains 'Bob'))", maxentries: 0,
  });

  await page.goto('/app/#/library/playlists');
  await page.getByRole('button', { name: 'New smart playlist' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('By Alice');
  await dialog.getByLabel('Contains').fill('x');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already a playlist');
  await dialog.getByLabel('Name', { exact: true }).fill('Fresh');
  await dialog.getByLabel('Fill it with').selectOption('Recently added songs');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: 'Fresh' })).toBeVisible();
  expect((await api(page, 'SMARTPLS_GET', { plist: 'Fresh' })).result).toMatchObject({ type: 'newest', timerange: 30 * 86_400 });
});

test('keeps rules that the form doesn’t show', async ({ page }) => {
  const rules = { plist: 'Fresh', timerange: 86_400 * 400, sort: 'Added', sortdesc: false, maxentries: 3 };
  await api(page, 'SMARTPLS_NEWEST_SAVE', rules);
  await page.goto('/app/#/playlist/Fresh');
  await page.getByRole('button', { name: 'Edit rules' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Most songs').fill('4');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await api(page, 'SMARTPLS_GET', { plist: 'Fresh' })).result).toMatchObject({ ...rules, maxentries: 4 });
});

test('shows song details, a rating and lyrics that follow the song', async ({ page }) => {
  // myMPD can't ask a player on another machine or in another container for its folder.
  await api(page, 'CONNECTION_SAVE', { musicDirectory: '/var/lib/mpd/music' });
  await page.goto('/app/#/search/First');
  await page.getByRole('link', { name: 'Details and lyrics of First Song' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('First Song');
  await expect(page.getByText('44.1 kHz')).toBeVisible();
  await page.getByRole('button', { name: 'Rate 4 stars' }).click();
  await expect(page.getByRole('button', { name: 'Remove rating' })).toBeVisible();
  expect((await api(page, 'SONG_DETAILS', { uri: 'one.mp3' })).result.rating).toBe(8);
  await page.getByRole('button', { name: 'Remove rating' }).click();
  await expect(page.getByRole('button', { name: 'Rate 4 stars' })).toBeVisible();

  await expect(page.getByText('Counting lights along the shore')).toBeVisible();
  await page.getByRole('button', { name: 'Play now' }).click();
  const line = (text: string) => page.getByRole('listitem').filter({ hasText: text });
  await expect(line('Paper boats')).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: 'Counting lights along the shore' }).click();
  await expect(line('Counting lights')).toHaveAttribute('aria-current', 'true');
  expect((await api(page, 'PLAYER_STATE')).result.elapsedTime).toBeGreaterThanOrEqual(39);
  await api(page, 'CONNECTION_SAVE', { musicDirectory: 'auto' });
});
