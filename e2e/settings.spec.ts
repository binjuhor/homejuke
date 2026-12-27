import { expect, type Page, test } from '@playwright/test';
import { api } from './api';
import { guest, sessionOf } from './log-in';

const allSettings = async (page: Page) => (await api(page, 'SETTINGS_GET')).result as Record<string, any>;
const group = (page: Page, name: string) => page.getByRole('form', { name });
const saveIn = async (page: Page, name: string) => {
  await group(page, name).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible();
};
const DEFAULTS = {
  random: false, repeat: false, single: '0', consume: '0', crossfade: 0, replaygain: 'off', mixrampDb: 0,
  mixrampDelay: -1, autoPlay: false, jukeboxMode: 'off', jukeboxPlaylist: 'Database', jukeboxQueueLength: 1,
};

test.beforeEach(async ({ page }) => {
  await api(page, 'PLAYER_OPTIONS_SET', DEFAULTS);
  for (const name of (await allSettings(page)).partition.presets) await api(page, 'PRESET_RM', { name });
  await api(page, 'QUEUE_CLEAR');
});

test('changes one playback option and leaves every other setting alone', async ({ page }) => {
  const before = await allSettings(page);
  await page.goto('/app/#/settings');
  await group(page, 'Playback options').getByLabel('Crossfade (seconds)').fill('7');
  // Changed on another device while this form is open.
  await api(page, 'PLAYER_OPTIONS_SET', { replaygain: 'track' });
  await saveIn(page, 'Playback options');
  await expect(group(page, 'Playback options').getByRole('button', { name: 'Save' })).toBeFocused();
  await expect.poll(async () => (await allSettings(page)).partition).toEqual({ ...before.partition, crossfade: 7, replaygain: 'track' });
  const after = await allSettings(page);
  expect({ ...after, partition: null }).toEqual({ ...before, partition: null });
});

test('saves, uses and deletes a preset', async ({ page }) => {
  await api(page, 'PLAYER_OPTIONS_SET', { crossfade: 4, consume: '1' });
  await page.goto('/app/#/settings');
  await page.getByRole('button', { name: 'Save current options as preset' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Evening');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Evening', { exact: true })).toBeVisible();
  await api(page, 'PLAYER_OPTIONS_SET', { crossfade: 0, consume: '0' });
  await page.getByRole('button', { name: 'Use preset Evening' }).click();
  await expect.poll(async () => (await allSettings(page)).partition).toMatchObject({ crossfade: 4, consume: '1' });
  await expect(page.getByLabel('Crossfade (seconds)')).toHaveValue('4');
  await page.getByRole('button', { name: 'Delete preset Evening' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: 'Use preset Evening' })).toHaveCount(0);
  expect((await allSettings(page)).partition.presets).toEqual([]);
});

test('explains why the jukebox turned itself off', async ({ page }) => {
  await page.goto('/app/#/settings/jukebox');
  await page.getByRole('combobox', { name: 'Add', exact: true }).selectOption('Random songs');
  await group(page, 'Jukebox options').getByRole('button', { name: 'Save' }).click();
  // The test library is far too small for it.
  await expect(group(page, 'Jukebox options').getByRole('alert')).toContainText('couldn’t start');
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('turned itself off');
  await expect(page.getByRole('combobox', { name: 'Add', exact: true })).toHaveValue('off');
});

test('turns an output off and on', async ({ page }) => {
  await page.goto('/app/#/settings/outputs');
  const output = page.getByRole('switch', { name: 'Silent' });
  const enabled = async () => (await api(page, 'PLAYER_OUTPUT_LIST', { offset: 0, limit: 10 })).result.data[0].enabled;
  await expect(output).toBeChecked();
  await output.click();
  await expect(output).not.toBeChecked();
  expect(await enabled()).toBe(false);
  await output.click();
  await expect(output).toBeChecked();
  expect(await enabled()).toBe(true);
});

test('changes the settings of a sound card', async ({ page }) => {
  const attributes = async () => (await api(page, 'PLAYER_OUTPUT_GET', { outputName: 'Sound card' })).result.attributes;
  const before = await attributes();
  await page.goto('/app/#/settings/outputs');
  await page.getByRole('button', { name: 'Settings of Sound card' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('allowed_formats')).toHaveValue('');
  await dialog.getByLabel('dop').fill('1');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await attributes()).toEqual({ ...before, dop: '1' });
});

test('shows library facts and updates the library', async ({ page }) => {
  await page.goto('/app/#/settings/library');
  await expect(page.getByText('Songs', { exact: true }).locator('+ dd')).toHaveText(/^[5-9]$/);
  await page.getByRole('button', { name: 'Start: Look for new music' }).click();
  await expect(page.getByText('Started: Look for new music')).toBeVisible();
});

test('changes server settings one by one and never shows the password', async ({ page }) => {
  const before = await allSettings(page);
  await page.goto('/app/#/settings/server');
  const volume = group(page, 'Volume limits');
  await volume.getByLabel('Lowest volume (%)').fill('100');
  await volume.getByRole('button', { name: 'Save' }).click();
  await expect(volume.getByRole('alert')).toContainText('must be above');
  await volume.getByLabel('Lowest volume (%)').fill('0');
  await volume.getByLabel('Step (%)').fill('7');
  await saveIn(page, 'Volume limits');
  await expect.poll(() => allSettings(page)).toEqual({ ...before, volumeStep: 7 });
  await api(page, 'SETTINGS_SET', { volumeStep: before.volumeStep });
  const connection = group(page, 'Connection to the player (MPD)');
  await expect(connection.getByLabel('Host')).toHaveValue('mpd');
  await expect(connection.getByRole('textbox', { name: 'Password' })).toHaveValue('');
  expect(await page.content()).not.toContain('dontsetpassword');
});

test.describe('someone without admin rights', () => {
  test.use({ storageState: sessionOf(guest) });

  test('can’t open server settings but can choose playback options', async ({ page }) => {
    await page.goto('/app/#/settings/server');
    await expect(page.getByText('Only an administrator can do this.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Server', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Playback', exact: true }).click();
    await group(page, 'Playback options').getByLabel('Crossfade (seconds)').fill('2');
    await saveIn(page, 'Playback options');
    await expect(page.getByRole('button', { name: 'Save current options as preset' })).toHaveCount(0);
  });
});
