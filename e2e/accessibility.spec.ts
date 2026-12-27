import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api } from './api';
import { open, PAGES, playTwoSongs } from './pages';

test.beforeEach(({ page }) => playTwoSongs(page));

for (const scheme of ['light', 'dark'] as const) {
  test(`has no serious accessibility problems in the ${scheme} theme`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const problems: string[] = [];
    for (const path of PAGES) {
      await open(page, path);
      const { violations } = await new AxeBuilder({ page }).analyze();
      for (const { id, impact, nodes } of violations) {
        if (impact !== 'serious' && impact !== 'critical') continue;
        problems.push(`/${path} ${id}: ${nodes.map((node) => node.target.join(' ')).join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });
}

test('the login page has no serious accessibility problems', async ({ browser, baseURL }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ baseURL, colorScheme, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto('/login');
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(({ id }) => id)).toEqual([]);
    await context.close();
  }
});

test('is controlled with the keyboard, unless that is turned off', async ({ page }) => {
  await open(page, 'library/folders');
  const state = async () => (await api(page, 'PLAYER_STATE')).result;
  await page.keyboard.press('Space');
  await expect.poll(async () => (await state()).state).toBe('pause');
  await page.keyboard.press('l');
  await expect.poll(async () => (await state()).elapsedTime).toBeGreaterThanOrEqual(10);
  // Also after using a slider, and without scrolling while a key is held.
  await page.getByRole('slider', { name: 'Volume' }).focus();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await state()).state).toBe('play');
  // The key does what the button shows, so the page has to know first.
  await expect(page.getByRole('button', { name: 'Pause' }).first()).toBeVisible();
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect.poll(async () => (await state()).state).toBe('pause');
  const before = (await state()).elapsedTime;
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  await expect.poll(async () => (await state()).elapsedTime).toBeGreaterThanOrEqual(before + 19);
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox')).toBeFocused();
  // Typing is not a command.
  await page.keyboard.type('n p');
  await expect(page.getByRole('searchbox')).toHaveValue('n p');
  expect((await state()).state).toBe('pause');
  expect((await state()).songPos).toBe(0);
  await expect(page.getByText('No songs match')).toBeVisible();
  await page.getByText('No songs match').click();
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await expect(page.getByRole('searchbox')).toHaveValue('n p');

  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('switch').uncheck();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByText('No songs match').click();
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  expect((await state()).state).toBe('pause');
});
