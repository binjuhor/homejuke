import { expect, type Page, test } from '@playwright/test';

const api = (page: Page, method: string, params: object = {}) =>
  page.request.post('/api/default', { data: { jsonrpc: '2.0', id: 1, method: `MYMPD_API_${method}`, params } });
const icons = async (page: Page) =>
  (await (await api(page, 'HOME_ICON_LIST', { offset: 0, limit: 100 })).json()).result.data as { name: string }[];
const names = async (page: Page) => (await icons(page)).map((icon) => icon.name);
const addIcon = (page: Page, name: string, cmd: string, options: string[]) =>
  api(page, 'HOME_ICON_SAVE', {
    replace: false, oldpos: 0, name, ligature: 'code', bgcolor: '#28a745', color: '#f8f9fa', image: '', cmd, options,
  });
const shortcuts = (page: Page) => page.getByRole('region', { name: 'Shortcuts' });

test.beforeEach(async ({ page }) => {
  for (const _icon of await icons(page)) await api(page, 'HOME_ICON_RM', { pos: 0 });
  await api(page, 'QUEUE_CLEAR');
});

test('asks for every kind of input a script can have', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('button', { name: 'Run EveryInput' }).click();
  const dialog = page.getByRole('dialog', { name: 'EveryInput' });
  await dialog.getByLabel('Name').fill('Tết & "co"');
  await dialog.getByLabel('Secret').fill('s3cret');
  await expect(dialog.getByLabel('Secret')).toHaveAttribute('type', 'password');
  await dialog.getByLabel('Loud').check();
  await dialog.getByLabel('Room').selectOption('Living room');
  await dialog.getByLabel('fast').check();
  await dialog.getByLabel('Mon').check();
  await dialog.getByLabel('Wed').check();
  await dialog.getByRole('button', { name: 'Run' }).click();
  await expect(
    page.getByText('Name=Tết & "co", Secret=s3cret, Loud=true, Token=, Room=Living room, Speed=fast, Days=Mon;;Wed'),
  ).toBeVisible();
});

test('answers a question from a running script', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('button', { name: 'Run AskMe' }).click();
  const dialog = page.getByRole('dialog', { name: 'How do you feel?' });
  await expect(dialog.getByLabel('Mood')).toHaveValue('loud');
  await expect(dialog.getByLabel('Who')).toHaveValue('everyone');
  await dialog.getByLabel('Mood').selectOption({ label: 'Quiet evening' });
  await dialog.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText('You chose calm for everyone')).toBeVisible();
});

test('runs PlayNCT from a shortcut and shows the name of the song', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('button', { name: 'Add PlayNCT to the home page' }).click();
  await expect(page.getByRole('button', { name: 'Add PlayNCT to the home page' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await shortcuts(page).getByRole('button', { name: 'PlayNCT' }).click();
  const dialog = page.getByRole('dialog', { name: 'PlayNCT' });
  await dialog.getByLabel('NctLink').fill('https://www.nct.vn/playlist/abc');
  await dialog.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText('Added 3 songs from NhacCuaTui.')).toBeVisible();
  const last = page.getByRole('region', { name: 'Up next' }).getByRole('listitem').last();
  await expect(last).toContainText('Tết ccc');
  await expect(last).toContainText('Quốc Hùng & CT');
});

test('runs PlayYouTube from the scripts page', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('button', { name: 'Run PlayYouTube' }).click();
  const dialog = page.getByRole('dialog', { name: 'PlayYouTube' });
  await dialog.getByLabel('YoutubeLink').fill('https://youtu.be/dQw4w9WgXcQ');
  await dialog.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText('Added 1 song from YouTube.')).toBeVisible();
});

test('reorders and removes shortcuts, but never the wrong one', async ({ page }) => {
  await addIcon(page, 'One', 'execScriptFromOptions', ['AskMe', '']);
  await addIcon(page, 'Two', 'execScriptFromOptions', ['AskMe', '']);
  await addIcon(page, 'Three', 'appendPlayQueue', ['song', 'two.mp3']);
  await page.goto('/app/');
  await shortcuts(page).getByRole('button', { name: 'Edit shortcuts' }).click();
  await shortcuts(page).getByRole('button', { name: 'Move shortcut One later' }).click();
  await expect.poll(() => names(page)).toEqual(['Two', 'One', 'Three']);
  await expect(shortcuts(page).getByRole('button', { name: 'Move shortcut One later' })).toBeFocused();
  await shortcuts(page).getByRole('button', { name: 'Move shortcut Three earlier' }).click();
  await expect.poll(() => names(page)).toEqual(['Two', 'Three', 'One']);
  await shortcuts(page).getByRole('button', { name: 'Three', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Second Song');

  // Without live events, the page doesn't learn about changes made elsewhere.
  await page.routeWebSocket('**/ws/**', () => {});
  await page.reload();
  await expect(shortcuts(page).getByRole('listitem')).toHaveCount(3);
  // The page refreshes once more when its socket opens.
  await page.waitForLoadState('networkidle');
  await api(page, 'HOME_ICON_RM', { pos: 0 });
  await shortcuts(page).getByRole('button', { name: 'Edit shortcuts' }).click();
  await shortcuts(page).getByRole('button', { name: 'Remove shortcut Three' }).click();
  await expect(page.getByText('The shortcuts changed on another device')).toBeVisible();
  await expect(shortcuts(page).getByRole('listitem')).toHaveCount(2);
  await shortcuts(page).getByRole('button', { name: 'Remove shortcut Three' }).click();
  await expect.poll(() => names(page)).toEqual(['One']);
});

test('only gives song names to people who are logged in', async ({ page, playwright, baseURL }) => {
  for (const address of ['/nct-info?url=abc', '/youtube-info?id=dQw4w9WgXcQ']) {
    expect((await page.request.get(address)).status()).toBe(200);
    expect((await page.request.post(address)).status()).toBe(403);
  }
  const visitor = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  for (const address of ['/nct-info?url=abc', '/youtube-info?id=dQw4w9WgXcQ']) {
    expect((await visitor.get(address)).status()).toBe(401);
  }
  await visitor.dispose();
});

test('copes with widgets and scripts it knows little about', async ({ page }) => {
  await api(page, 'HOME_WIDGET_IFRAME_SAVE', {
    replace: false, oldpos: 0, name: 'Weather', uri: 'https://example.com', size: '2x2', refresh: 0,
  });
  await api(page, 'PLAYLIST_CONTENT_APPEND_URIS', { plist: 'Favourites', uris: ['one.mp3'] });
  await page.goto('/app/#/playlist/Favourites');
  await page.getByRole('button', { name: 'Add Favourites to the home page' }).click();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(shortcuts(page).getByRole('listitem')).toHaveCount(1);
  await shortcuts(page).getByRole('button', { name: 'Edit shortcuts' }).click();
  await shortcuts(page).getByRole('button', { name: 'Remove shortcut Favourites' }).click();
  await expect.poll(() => names(page)).toEqual(['Weather']);

  await page.getByRole('link', { name: 'Scripts' }).click();
  await page.getByRole('button', { name: 'Run Bare' }).click();
  await expect(page.getByText('Bare script ran')).toBeVisible();
});

test('uses the current inputs of a script whose shortcut is outdated', async ({ page }) => {
  await addIcon(page, 'Old', 'execScriptFromOptions', ['PlayNCT', 'Removed input']);
  await page.goto('/app/');
  await shortcuts(page).getByRole('button', { name: 'Old', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('NctLink')).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('Removed input')).toHaveCount(0);
});

test('keeps the player working when a page breaks', async ({ page }) => {
  await page.route('**/api/default', async (route) => {
    if (!route.request().postData()?.includes('SCRIPT_LIST')) return route.continue();
    await route.fulfill({ json: { result: { data: [{ name: 'Broken', metadata: { arguments: 5 } }] } } });
  });
  await page.goto('/app/#/scripts');
  await expect(page.getByText('This page ran into a problem.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Player' })).toBeVisible();
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library');
});
