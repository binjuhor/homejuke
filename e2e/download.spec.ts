import { stat } from 'node:fs/promises';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { api } from './api';
import { open } from './pages';

const YOUTUBE = 'http://youtube-proxy:5000/stream?id=dQw4w9WgXcQ';

async function save(page: Page, button: Locator): Promise<{ name: string; size: number }> {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: download.suggestedFilename(), size: (await stat(await download.path())).size };
}

test('saves files and songs from links on this device', async ({ page }) => {
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'QUEUE_APPEND_URIS', { uris: ["Folder & Co/it's.mp3", YOUTUBE], play: true });
  await open(page, '');
  const queue = page.getByRole('region', { name: 'Up next' });
  const file = await save(page, queue.getByRole('button', { name: 'Download It\'s "quoted"' }));
  expect(file.name).toBe("it's.mp3");
  expect(file.size).toBeGreaterThan(100_000);

  const button = queue.getByRole('button', { name: 'Download Video dQw4w9WgXcQ' });
  const video = await save(page, button);
  expect(video.name).toBe('Video dQw4w9WgXcQ - Test Channel.mp3');
  expect(video.size).toBeGreaterThan(100_000);
  await expect(page.getByText('Preparing the download.')).toBeVisible();

  await api(page, 'SONG_RENAME', { uri: YOUTUBE, title: 'Đêm: 1/2', artist: 'Chi' });
  expect((await save(page, queue.getByRole('button', { name: 'Download Đêm: 1/2' }))).name).toBe('Đêm_ 1_2 - Chi.mp3');
  await api(page, 'SONG_RENAME', { uri: YOUTUBE, title: '', artist: '' });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('has the download in the menu of a song', async ({ page }) => {
    await open(page, 'search/First');
    await page.getByRole('button', { name: 'More for First Song' }).click();
    expect((await save(page, page.getByRole('button', { name: 'Download', exact: true }))).name).toBe('one.mp3');
  });
});
