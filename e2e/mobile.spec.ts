import { expect, test } from '@playwright/test';
import { api } from './api';
import { open, PAGES, playTwoSongs } from './pages';

test.beforeEach(({ page }) => playTwoSongs(page));

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test('every page fits, and buttons are large enough to tap', async ({ page }) => {
    test.setTimeout(60_000);
    // The home page has more buttons with a shortcut and a widget.
    const look = { replace: false, oldpos: 0, ligature: 'code', bgcolor: '#28a745', color: '#f8f9fa', image: '' };
    await api(page, 'HOME_ICON_SAVE', { ...look, name: 'Pinned', cmd: 'execScriptFromOptions', options: ['Bare'] });
    const widget = { replace: false, oldpos: 0, name: 'Widget', refresh: 0, size: '2x2', script: 'Widget', arguments: {} };
    expect((await api(page, 'HOME_WIDGET_SCRIPT_SAVE', widget)).error).toBeUndefined();
    await open(page, '');
    await expect(page.getByRole('button', { name: /^Edit (shortcuts|widgets)/ })).toHaveCount(2);
    for (const path of PAGES) {
      await open(page, path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(360);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('button, nav a, select, input:not([type=checkbox], [type=radio])')]
          .filter((element) => element.checkVisibility() && !element.closest('[role=status], [popover]'))
          .map((element) => ({ name: element.getAttribute('aria-label') ?? element.textContent, box: element.getBoundingClientRect() }))
          .filter(({ box }) => box.height < 40 || box.width < 40)
          .map(({ name, box }) => `${name}: ${Math.round(box.width)}×${Math.round(box.height)}`),
      );
      expect.soft(small, path).toEqual([]);
    }
  });

  test.afterEach(async ({ page }) => {
    const { data } = (await api(page, 'HOME_ICON_LIST', { offset: 0, limit: 100 })).result;
    for (const _icon of data) await api(page, 'HOME_ICON_RM', { pos: 0 });
  });

  test('opens the full-screen player and returns to the page before', async ({ page }) => {
    await open(page, 'library/folders');
    const bar = page.getByRole('region', { name: 'Player' });
    await bar.getByRole('link', { name: 'Open player: First Song' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('First Song');
    await expect(bar).toHaveCount(0);
    const fits = await page.evaluate(() => {
      const nav = document.querySelector('footer nav')!.getBoundingClientRect().top;
      const volume = [...document.querySelectorAll('input[type=range]')].at(-1)!.getBoundingClientRect().bottom;
      return volume <= nav;
    });
    expect(fits).toBe(true);
    await page.getByRole('button', { name: 'Next song' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Second Song');
    await page.getByRole('button', { name: 'Close player' }).click();
    await expect(page).toHaveURL(/#\/library\/folders$/);
    await expect(bar).toBeVisible();
  });

  test('closing the player never leaves the app', async ({ page }) => {
    await page.goto('/login?next=app'); // Another page before the app.
    await page.goto('/app/?other');
    await open(page, 'playing');
    await page.getByRole('link', { name: 'Library' }).click();
    await expect(page).toHaveURL(/#\/library/);
    await page.goBack();
    await page.getByRole('button', { name: 'Close player' }).click();
    await expect(page).toHaveURL(/\/app\/#\/$/);
  });

  test('offers less common actions in a menu', async ({ page }) => {
    await open(page, 'search/Second');
    await page.getByRole('button', { name: 'More for Second Song' }).click();
    const menu = page.getByRole('dialog', { name: 'Second Song' });
    await menu.getByRole('button', { name: 'Add to queue' }).click();
    await expect.poll(async () => (await api(page, 'PLAYER_STATE')).result.queueLength).toBe(3);
    await page.getByRole('button', { name: 'More for Second Song' }).click();
    await menu.getByRole('button', { name: 'Add to a playlist' }).click();
    await expect(page.getByRole('dialog', { name: /playlist/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'More for Second Song' }).click();
    await menu.getByRole('button', { name: 'Details and lyrics' }).click();
    await expect(page).toHaveURL(/#\/song\/two\.mp3$/);
  });
});
