import { expect, type Page, test } from '@playwright/test';
import { api } from './api';
import { open } from './pages';

const SCRIPT = 'RemoveUploads';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Upload music' });
const play = (page: Page, name: string) => page.getByRole('main').getByRole('button', { name: `Play ${name} now` });

/** Silence that is a real song. */
function song(name: string, seconds = 1) {
  const sound = Buffer.alloc(seconds * 16_000);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + sound.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(16_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(sound.length, 40);
  return { name, mimeType: 'audio/wav', buffer: Buffer.concat([head, sound]) };
}

async function upload(page: Page, files: ReturnType<typeof song>[]): Promise<void> {
  await page.getByRole('button', { name: 'Upload music' }).click();
  await dialog(page).getByLabel('Songs from this device').setInputFiles(files);
  await dialog(page).getByRole('button', { name: 'Upload' }).click();
}

// Nothing in the app deletes files, but scripts can.
test.afterEach(async ({ page }) => {
  const content = `os.execute("cd /var/lib/mpd/music && rm -f up-*.wav youtube/up-*.wav")`;
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'SCRIPT_SAVE', { script: SCRIPT, oldscript: '', order: 0, file: '', version: 0, arguments: [], content });
  await api(page, 'SCRIPT_EXECUTE', { script: SCRIPT, arguments: {} });
  await expect
    .poll(async () => {
      await api(page, 'DATABASE_UPDATE', { uri: '' });
      const params = { offset: 0, limit: 10, expression: "(file contains 'up-')", sort: 'Title', sortdesc: false, fields: ['Title'] };
      return (await api(page, 'DATABASE_SEARCH', params)).result?.data.length;
    })
    .toBe(0);
  await api(page, 'SCRIPT_RM', { script: SCRIPT });
});

test('adds songs that can be played right away', async ({ page, context }) => {
  await open(page, 'library/folders');
  const other = await context.newPage();
  await open(other, 'library/folders');
  await upload(page, [song('up-Tết & "1" 50%.wav', 30), song('up-2.wav')]);
  await expect(page.getByText('Added 2 songs to the library.')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(play(page, 'up-2.wav')).toBeVisible();
  // Other devices show them too.
  await expect(play(other, 'up-2.wav')).toBeVisible();
  await play(page, 'up-Tết & "1" 50%.wav').click();
  await expect.poll(async () => (await api(page, 'PLAYER_CURRENT_SONG')).result?.uri).toBe('up-Tết & "1" 50%.wav');
  expect((await api(page, 'PLAYER_STATE')).result.state).toBe('play');
});

test('adds songs to the folder that is open', async ({ page }) => {
  await open(page, 'folder/youtube');
  await upload(page, [song('up-3.wav')]);
  await expect(page.getByText('Added 1 song to the library.')).toBeVisible();
  await expect(play(page, 'up-3.wav')).toBeVisible();
  expect((await api(page, 'SONG_DETAILS', { uri: 'youtube/up-3.wav' })).result.Duration).toBe(1);
});

test('explains what went wrong and keeps the songs that worked', async ({ page }) => {
  await open(page, 'library/folders');
  const fake = { ...song('up-fake.wav'), buffer: Buffer.from('not a song') };
  await upload(page, [fake, song('up-4.wav')]);
  await expect(dialog(page).getByRole('alert')).toHaveText('1 song could not be added.');
  await expect(dialog(page).getByRole('listitem').first()).toContainText('isn\'t a song that HomeJuke can play');
  await expect(dialog(page).getByRole('listitem').last()).toContainText('Added');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(play(page, 'up-4.wav')).toBeVisible();

  // A song that is there already stays as it is.
  await upload(page, [song('up-4.wav', 9)]);
  await expect(dialog(page)).toContainText('There is already a file with this name in this folder.');
  expect((await api(page, 'SONG_DETAILS', { uri: 'up-4.wav' })).result.Duration).toBe(1);
});

test('says when a folder can’t be changed', async ({ page }) => {
  await open(page, `folder/${encodeURIComponent('Folder & Co')}`);
  await upload(page, [song('up-5.wav')]);
  await expect(dialog(page)).toContainText('HomeJuke may not change files in this folder.');
});

test('refuses other places, other types and other sites', async ({ page, baseURL }) => {
  const send = async (folder: string, name: string, headers: Record<string, string> = {}) => {
    const query = new URLSearchParams({ folder, name });
    const type = { 'Content-Type': 'application/octet-stream' };
    return (await page.request.post(`/upload?${query}`, { data: song(name).buffer, headers: { ...type, ...headers } })).status();
  };
  for (const [folder, name] of [['..', 'up-6.wav'], ['', '../up-6.wav'], ['', 'up-6.lua'], ['', '.up-6.wav'], ['none', 'up-6.wav']]) {
    expect(await send(folder!, name!), `${folder}/${name}`).toBe(422);
  }
  expect(await send('', 'up-6.wav', { 'Content-Type': 'text/plain' })).toBe(400);
  expect(await send('', 'up-6.wav', { Origin: 'http://evil.example' })).toBe(403);
  expect(await send('', 'up-6.wav', { Origin: baseURL! })).toBe(200);
});
