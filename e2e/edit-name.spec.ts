import { expect, type Page, test } from '@playwright/test';
import { api } from './api';
import { open } from './pages';

const YOUTUBE = 'http://youtube-proxy:5000/stream?id=dQw4w9WgXcQ';
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const nowPlaying = (page: Page) => page.getByRole('region', { name: 'Now playing' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Edit name' });

async function rename(page: Page, title: string, artist: string): Promise<void> {
  await dialog(page).getByLabel('Title').fill(title);
  await dialog(page).getByLabel('Artist').fill(artist);
  await dialog(page).getByRole('button', { name: 'Save' }).click();
}

async function play(page: Page, uri: string): Promise<void> {
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'QUEUE_APPEND_URIS', { uris: [uri], play: true });
}

test.afterEach(async ({ page }) => {
  await api(page, 'SONG_RENAME', { uri: 'two.mp3', title: 'Second Song', artist: 'Bob' });
  await api(page, 'SONG_RENAME', { uri: YOUTUBE, title: '', artist: '' });
});

test('changes the name inside a file while it plays', async ({ page, context }) => {
  await play(page, 'two.mp3');
  await open(page, '');
  const other = await context.newPage();
  await open(other, 'song/two.mp3');
  await expect(heading(other)).toHaveText('Second Song');

  await nowPlaying(page).getByRole('button', { name: 'Edit the name of Second Song' }).click();
  await expect(dialog(page).getByLabel('Title')).toHaveValue('Second Song');
  await expect(dialog(page).getByLabel('Artist')).toHaveValue('Bob');
  await rename(page, 'Đêm "2" & <b>', 'Chi');
  await expect(dialog(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText('Đêm "2" & <b>');
  await expect(nowPlaying(page)).toContainText('Chi · Test Album');
  // Other devices show it too.
  await expect(heading(other)).toHaveText('Đêm "2" & <b>');
  expect((await api(page, 'PLAYER_STATE')).result.state).toBe('play');

  const { result } = await api(page, 'SONG_DETAILS', { uri: 'two.mp3' });
  expect([result.Title, result.Artist]).toEqual(['Đêm "2" & <b>', ['Chi']]);
  await open(page, 'search/Đêm');
  await expect(page.getByRole('button', { name: 'Play Đêm "2" & <b> now' })).toBeVisible();
});

test('gives a YouTube song another name and takes it back', async ({ page }) => {
  await play(page, YOUTUBE);
  await open(page, '');
  await expect(heading(page)).toHaveText('Video dQw4w9WgXcQ');
  const queue = page.getByRole('region', { name: 'Up next' });
  await queue.getByRole('button', { name: 'Edit the name of Video dQw4w9WgXcQ' }).click();
  await rename(page, 'My Song', 'My Artist');
  await expect(heading(page)).toHaveText('My Song');
  await expect(queue).toContainText('My Artist');
  await page.reload();
  await expect(heading(page)).toHaveText('My Song');

  await nowPlaying(page).getByRole('button', { name: 'Edit the name of My Song' }).click();
  await rename(page, '', '');
  await expect(heading(page)).toHaveText('Video dQw4w9WgXcQ');
  await expect(nowPlaying(page)).toContainText('Test Channel');
});

test('explains why a file can’t be changed', async ({ page }) => {
  await open(page, `song/${encodeURIComponent("Folder & Co/it's.mp3")}`);
  await page.getByRole('button', { name: 'Edit the name of It\'s "quoted"' }).click();
  await rename(page, 'Other', 'Dana');
  await expect(dialog(page).getByRole('alert')).toContainText('HomeJuke may not change files in this folder.');
  for (const uri of ['../accounts', 'missing.mp3', 'https://example.com/radio']) {
    expect((await api(page, 'SONG_RENAME', { uri, title: 'x', artist: '' })).error, uri).toBeTruthy();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('has the name in the menu of a song', async ({ page }) => {
    await open(page, 'search/Second');
    await page.getByRole('button', { name: 'More for Second Song' }).click();
    await page.getByRole('button', { name: 'Edit name' }).click();
    await rename(page, 'Second Song', 'Bobby');
    await expect(page.getByRole('main')).toContainText('Bobby');
  });
});
