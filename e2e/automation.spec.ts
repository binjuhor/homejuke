import { generateKeyPairSync, sign } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { SIGNING_KEY } from '../src/features/scripts/signature';
import { api, withoutMympd } from './api';

const paging = { offset: 0, limit: 100 };
const list = async (page: Page, method: string) => (await api(page, method, paging)).result.data as any[];
const everyDay = Array(7).fill(true);
const saveScript = (page: Page, script: string, content: string, inputs: string[] = []) =>
  api(page, 'SCRIPT_SAVE', { script, oldscript: '', file: '', version: 0, order: 1, content, arguments: inputs });
const code = (page: Page) => page.getByLabel('Code (Lua)');
const save = (page: Page) => page.getByRole('button', { name: 'Save' }).click();

const TEST_SCRIPTS = ['Made here', 'Made there', 'Renamed', 'Imported', 'My import'];

test.beforeEach(async ({ page }) => {
  for (const _icon of await list(page, 'HOME_ICON_LIST')) await api(page, 'HOME_ICON_RM', { pos: 0 });
  for (const _trigger of await list(page, 'TRIGGER_LIST')) await api(page, 'TRIGGER_RM', { id: 0 });
  for (const { timerid } of await list(page, 'TIMER_LIST')) await api(page, 'TIMER_RM', { timerid });
  for (const { key } of await list(page, 'SCRIPT_VAR_LIST')) await api(page, 'SCRIPT_VAR_DELETE', { key });
  for (const script of TEST_SCRIPTS) await api(page, 'SCRIPT_RM', { script });
});

test('writes, checks, renames and deletes a script', async ({ page }) => {
  await page.goto('/app/#/scripts');
  await page.getByRole('link', { name: 'New script' }).click();
  await page.getByLabel('Name').fill('Made here');
  await page.getByLabel('Inputs').fill('Who\n\nRoom|select;Kitchen;Living room');
  await code(page).fill('retrun 1 +');
  await page.getByRole('button', { name: 'Check for errors' }).click();
  await expect(page.getByRole('alert')).toContainText('syntax error');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('syntax error');
  const lua = 'local a = "quote \\\\ \\"x\\""\n\n-- Tết\nreturn "Hi " .. mympd_arguments.Who .. " in " .. mympd_arguments.Room';
  await code(page).fill(lua);
  await page.getByRole('button', { name: 'Check for errors' }).click();
  await expect(page.getByText('No syntax errors found.')).toBeVisible();
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Made here');
  expect((await api(page, 'SCRIPT_GET', { script: 'Made here' })).result).toMatchObject({
    content: lua,
    metadata: { order: 1, file: '', version: 0, arguments: ['Who', 'Room|select;Kitchen;Living room'] },
  });

  await page.getByRole('button', { name: 'Run' }).click();
  await page.getByRole('dialog').getByLabel('Who').fill('Chi');
  await page.getByRole('dialog').getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText('Hi Chi in Kitchen')).toBeVisible();

  // Never replaces another script.
  await page.getByLabel('Name').fill('Bare');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('already a script called “Bare”');
  expect((await api(page, 'SCRIPT_GET', { script: 'Bare' })).result.content).toContain('Bare script ran');

  await page.getByLabel('Name').fill('Renamed');
  await expect(page.getByText('that use the old name will stop working')).toBeVisible();
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed');
  expect((await api(page, 'SCRIPT_GET', { script: 'Made here' })).error).toBeTruthy();

  await page.getByRole('button', { name: 'Delete script' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: 'Run Bare' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run Renamed' })).toHaveCount(0);
  expect((await api(page, 'SCRIPT_GET', { script: 'Renamed' })).error).toBeTruthy();
});

test('keeps unsaved changes while visiting other pages', async ({ page }) => {
  await saveScript(page, 'Made here', 'return "one"');
  await page.goto('/app/#/scripts');
  await page.getByRole('link', { name: 'Edit Made here' }).click();
  await code(page).fill('return "two"');
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library');
  await page.goBack();
  await expect(code(page)).toHaveText('return "two"');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(code(page)).toHaveText('return "one"');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('edits code with the keyboard', async ({ page }) => {
  await saveScript(page, 'Made here', 'return 1');
  const content = async () => (await api(page, 'SCRIPT_GET', { script: 'Made here' })).result.content;
  await page.goto('/app/#/script/Made%20here');
  await code(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  // The letters and spaces must not control the player.
  await page.keyboard.type('if x then\nn = "p l"');
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved Made here')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Syntax error');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\nend');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved Made here')).toBeVisible();
  expect(await content()).toMatch(/^if x then\n\s+n = "p l"\n\s*end$/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(code(page)).not.toBeFocused();
});

test('never replaces a script that was changed somewhere else', async ({ page }) => {
  await saveScript(page, 'Made here', 'return "one"');
  await page.goto('/app/#/scripts');
  await page.getByRole('link', { name: 'Edit Made here' }).click();
  await code(page).fill('return "mine"');
  await saveScript(page, 'Made here', 'return "theirs"');
  // Also when the unsaved changes were left and opened again.
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library');
  await page.goBack();
  await expect(code(page)).toHaveText('return "mine"');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('was changed somewhere else');
  expect((await api(page, 'SCRIPT_GET', { script: 'Made here' })).result.content).toBe('return "theirs"');
  await save(page);
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  // The button is also disabled while saving.
  await expect
    .poll(async () => (await api(page, 'SCRIPT_GET', { script: 'Made here' })).result.content)
    .toBe('return "mine"');
});

test('never brings back a deleted timer', async ({ page }) => {
  await api(page, 'TIMER_SAVE', {
    timerid: 0, name: 'Gone', enabled: false, interval: 0, startHour: 6, startMinute: 0, weekdays: everyDay,
    action: 'player', subaction: 'stopplay', volume: 0, playlist: '', preset: '', arguments: {},
  });
  await page.goto('/app/#/scripts/timers');
  await page.getByRole('button', { name: 'Edit timer Gone' }).click();
  for (const { timerid } of await list(page, 'TIMER_LIST')) await api(page, 'TIMER_RM', { timerid });
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('This timer no longer exists.');
  expect(await list(page, 'TIMER_LIST')).toHaveLength(0);
});

test('refuses input names that myMPD would drop at its next start', async ({ page }) => {
  await saveScript(page, 'Made here', 'return 1', ['Your name']);
  await page.goto('/app/#/scripts/triggers');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Greets');
  await dialog.getByLabel('When').selectOption('A song is skipped');
  await dialog.getByLabel('Run this script').selectOption('Made here');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('can’t use the input “Your name”');
  expect(await list(page, 'TRIGGER_LIST')).toHaveLength(0);
});

test('shares scripts with classic myMPD in both directions', async ({ page, context }) => {
  test.skip(withoutMympd, 'There is no myMPD here');
  await page.goto('/app/#/scripts/new');
  await page.getByLabel('Name').fill('Made here');
  await page.getByLabel('Position').fill('7');
  await page.getByLabel('Inputs').fill('Room|select;Kitchen;Bath');
  await code(page).fill('return "from HomeJuke"');
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Made here');

  const classic = await context.newPage();
  await classic.goto('/?classic=1');
  await classic.waitForFunction(() => 'showEditScriptModal' in window && document.querySelector('#modalScriptsList tbody tr') !== null);
  await classic.evaluate(() => (window as any).showEditScriptModal('Made here'));
  await expect(classic.locator('#modalScriptsContentInput')).toHaveValue('return "from HomeJuke"');
  await expect(classic.locator('#modalScriptsOrderInput')).toHaveValue('7');
  await expect(classic.locator('#modalScriptsArgumentsInput option')).toHaveText(['Room|select;Kitchen;Bath']);

  await classic.locator('#modalScriptsScriptInput').fill('Made there');
  await classic.locator('#modalScriptsContentInput').fill('return "from classic"');
  await classic.evaluate(() => (window as any).saveScript(document.querySelector('#modalScriptsEditFooter button')));
  await expect.poll(async () => (await api(page, 'SCRIPT_GET', { script: 'Made there' })).result?.content).toBe('return "from classic"');
  await page.goto('/app/#/script/Made%20there');
  await expect(code(page)).toHaveText('return "from classic"');
  await expect(page.getByLabel('Position')).toHaveValue('7');
  await expect(page.getByLabel('Inputs')).toHaveValue('Room|select;Kitchen;Bath');
});

test('manages script variables', async ({ page }) => {
  await page.goto('/app/#/scripts/variables');
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('api key');
  await page.getByRole('dialog').getByLabel('Value').fill('a"b\\c');
  await save(page);
  await page.getByRole('button', { name: 'Edit variable api key' }).click();
  await expect(page.getByRole('dialog').getByLabel('Value')).toHaveValue('a"b\\c');
  await page.getByRole('dialog').getByLabel('Value').fill('new');
  await save(page);
  await expect.poll(() => list(page, 'SCRIPT_VAR_LIST')).toEqual([{ key: 'api key', value: 'new' }]);
  await page.getByRole('button', { name: 'Delete variable api key' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No variables yet.')).toBeVisible();
});

test('runs a script from a timer, also after turning it off and on', async ({ page }) => {
  await saveScript(page, 'Made here', 'return "Timer says " .. mympd_arguments.Word', ['Word']);
  await page.goto('/app/#/scripts/timers');
  await page.getByRole('button', { name: 'Add timer' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Often');
  await dialog.getByLabel('Start time').fill('00:00');
  await dialog.getByLabel('Repeat').selectOption('Custom');
  await dialog.getByRole('spinbutton', { name: 'Every' }).fill('5');
  await dialog.getByLabel('Unit').selectOption('seconds');
  await dialog.getByLabel('What to do').selectOption('Made here');
  await dialog.getByLabel('Word').fill('hello');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Every 5 seconds from 00:00 · Runs Made here')).toBeVisible();
  await expect(page.getByText('Timer says hello')).toBeVisible({ timeout: 8_000 });

  const toggle = page.getByRole('switch', { name: 'Timer Often' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText('Timer says hello')).toHaveCount(0, { timeout: 6_000 });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByText('Timer says hello')).toBeVisible({ timeout: 8_000 });
});

test('edits a timer without losing its settings', async ({ page }) => {
  const timer = {
    timerid: 0, name: 'Wake up', enabled: false, interval: 86400, startHour: 6, startMinute: 35,
    weekdays: [true, false, true, false, false, false, false], action: 'player', subaction: 'startplay',
    volume: 33, playlist: 'Gone list', preset: 'Night', arguments: {},
  };
  await api(page, 'TIMER_SAVE', timer);
  await page.goto('/app/#/scripts/timers');
  await expect(page.getByText('Mon, Wed at 06:35 · Plays “Gone list”')).toBeVisible();
  await page.getByRole('button', { name: 'Edit timer Wake up' }).click();
  const dialog = page.getByRole('dialog');
  for (const day of ['Mon', 'Wed']) await dialog.getByRole('checkbox', { name: day }).uncheck();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one day.');
  await dialog.getByRole('checkbox', { name: 'Fri' }).check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Fri at 06:35')).toBeVisible();
  const [{ timerid, ...saved }] = await list(page, 'TIMER_LIST');
  expect({ ...saved, timerid: 0 }).toEqual({ ...timer, weekdays: [false, false, false, false, true, false, false] });

  await page.getByRole('button', { name: 'Edit timer Wake up' }).click();
  await dialog.getByLabel('Repeat').selectOption('Once, then turn off');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Once at 06:35')).toBeVisible();
  expect((await list(page, 'TIMER_LIST'))[0]).toMatchObject({ interval: 0, weekdays: everyDay });
  await page.getByRole('button', { name: 'Delete timer Wake up' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No timers yet.')).toBeVisible();
});

test('runs a script from a trigger, and never changes the wrong one', async ({ page }) => {
  await saveScript(page, 'Made here', 'return "Trigger says " .. mympd_arguments.Word', ['Word']);
  await page.goto('/app/#/scripts/triggers');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('On options');
  await dialog.getByLabel('When').selectOption('A playback option changed');
  await dialog.getByLabel('Run this script').selectOption('Made here');
  await dialog.getByLabel('Word').fill('hi');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('A playback option changed · Runs Made here')).toBeVisible();
  await api(page, 'PLAYER_OPTIONS_SET', { random: true });
  await expect(page.getByText('Trigger says hi')).toBeVisible();
  await api(page, 'PLAYER_OPTIONS_SET', { random: false });

  // Sorted by name, so this takes over the first position.
  await api(page, 'TRIGGER_SAVE', { id: -1, name: 'A first', event: 4, partition: '!all!', script: 'Bare', arguments: {} });
  await page.getByRole('button', { name: 'Delete trigger On options' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog.getByRole('alert')).toContainText('changed on another device');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await list(page, 'TRIGGER_LIST')).toHaveLength(2);

  await page.getByRole('button', { name: 'Edit trigger A first' }).click();
  await dialog.getByLabel('When').selectOption('The volume changed');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('The volume changed · Runs Bare')).toBeVisible();
  expect((await list(page, 'TRIGGER_LIST'))[0]).toMatchObject({ name: 'A first', event: 16, partition: '!all!' });
  await page.getByRole('button', { name: 'Delete trigger On options' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await list(page, 'TRIGGER_LIST')).map(({ name }) => name)).toEqual(['A first']);
});

test('shows the output of a widget without running any code in it', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  await page.goto('/app/#/scripts');
  await page.getByRole('button', { name: 'Add widget', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Hello');
  await dialog.getByLabel('Run this script').selectOption('Widget');
  await dialog.getByLabel('Greeting').fill('Chào & "hi"');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  const widgets = page.getByRole('region', { name: 'Widgets' });
  await expect(widgets.getByText('Chào & "hi"')).toBeVisible();
  await expect(widgets.getByRole('link', { name: 'Good link' })).toHaveAttribute('href', 'https://example.com/');
  await expect(widgets.getByRole('link', { name: 'Bad link' })).toHaveCount(0);
  await widgets.getByText('Bad link').click();
  await expect(widgets.locator('.widget').locator('script, iframe, img, svg, [style], [onclick]')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(requests).not.toContain('/logout');
  expect(requests).not.toContain('/nowhere.png');
  await widgets.getByText('Evening songs').click();
  await expect(page).toHaveURL(/#\/playlist\/Evening$/);
  expect(await page.evaluate(() => (window as any).hacked)).toBeUndefined();
});

test('arranges and edits widgets separately from shortcuts', async ({ page }) => {
  const widget = (name: string, script: string) =>
    api(page, 'HOME_WIDGET_SCRIPT_SAVE', {
      replace: false, oldpos: 0, name, script, size: '1x1', refresh: 0, arguments: { Greeting: name },
    });
  await widget('One', 'Widget');
  await api(page, 'HOME_ICON_SAVE', {
    replace: false, oldpos: 0, name: 'Shortcut', ligature: 'code', bgcolor: '#28a745', color: '#f8f9fa', image: '',
    cmd: 'execScriptFromOptions', options: ['Bare', ''],
  });
  await widget('Two', 'Bare');
  await api(page, 'HOME_WIDGET_IFRAME_SAVE', {
    replace: false, oldpos: 0, name: 'Weather', uri: 'https://example.com', size: '2x2', refresh: 0,
  });
  const names = async () => (await list(page, 'HOME_ICON_LIST')).map(({ name }) => name);
  await page.goto('/app/');
  const widgets = page.getByRole('region', { name: 'Widgets' });
  await expect(widgets.getByRole('link', { name: 'Open web page' })).toHaveAttribute('href', 'https://example.com');
  await expect(widgets.getByText('didn’t return anything to show')).toBeVisible();
  await widgets.getByRole('button', { name: 'Edit widgets' }).click();
  await widgets.getByRole('button', { name: 'Move widget One later' }).click();
  await expect.poll(names).toEqual(['Shortcut', 'Two', 'One', 'Weather']);
  await widgets.getByRole('button', { name: 'Edit widget One' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Greeting')).toHaveValue('One');
  await dialog.getByLabel('Greeting').fill('Changed');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(widgets.getByText('Changed')).toBeVisible();
  await widgets.getByRole('button', { name: 'Remove widget Two' }).click();
  await expect.poll(names).toEqual(['Shortcut', 'One', 'Weather']);
});

test('imports and updates a published script, but only with a valid signature', async ({ page }) => {
  const file = 'Test/Imported.lua';
  let version = 1;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 4096 });
  // Stands in for the collection on the internet.
  await page.route('**/proxy?uri=*', async (route) => {
    const uri = new URL(route.request().url()).searchParams.get('uri')!;
    const header = JSON.stringify({ name: 'Imported', file, version, desc: 'd', order: 3, arguments: ['Who'] });
    const content = uri.includes('index.json')
      ? JSON.stringify({ [file]: { name: 'Imported', desc: 'A test script', version } })
      : `-- ${header}\nreturn "version ${version}"\n`;
    const body = uri.endsWith('.sig') ? sign('sha256', Buffer.from(content), privateKey).toString('base64') : content;
    await route.fulfill({ contentType: 'text/plain', body });
  });
  await page.goto('/app/#/scripts/import');
  await expect(page.getByRole('alert')).toContainText('can’t be trusted');
  await expect(page.getByRole('link', { name: 'Import Imported' })).toHaveCount(0);

  // From here on, the app trusts the key of this test.
  const testKey = Buffer.from(publicKey.export({ format: 'jwk' }).n!, 'base64url').toString('hex');
  let replaced = false;
  await page.route('**/app/assets/*.js', async (route) => {
    const response = await route.fetch();
    const script = await response.text();
    replaced ||= script.includes(SIGNING_KEY);
    await route.fulfill({ response, body: script.replace(SIGNING_KEY, testKey) });
  });
  await page.goto('/app/?trusted#/scripts/import');
  expect(replaced).toBe(true);
  await page.getByRole('link', { name: 'Import Imported' }).click();
  await expect(code(page)).toHaveText('return "version 1"\n');
  expect((await api(page, 'SCRIPT_GET', { script: 'Imported' })).error).toBeTruthy();
  await page.getByLabel('Name').fill('My import');
  await save(page);
  await expect(page.getByText('Imported from the myMPD project, version 1.')).toBeVisible();

  version = 2;
  await page.goto('/app/?updated#/scripts/import');
  await page.getByRole('link', { name: 'Update Imported' }).click();
  await expect(page.getByLabel('Name')).toHaveValue('My import');
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My import');
  await expect(page.getByText('Imported from the myMPD project, version 2.')).toBeVisible();
  expect((await api(page, 'SCRIPT_GET', { script: 'My import' })).result).toEqual(
    expect.objectContaining({ content: 'return "version 2"\n', metadata: { order: 3, file, version: 2, arguments: ['Who'] } }),
  );
});

test('automation pages fit on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await api(page, 'TIMER_SAVE', {
    timerid: 0, name: 'A timer with a rather long name', enabled: false, interval: 7200, startHour: 6, startMinute: 5,
    weekdays: [true, true, false, true, true, true, false], action: 'script', subaction: 'EveryInput', volume: 50,
    playlist: '', preset: '', arguments: {},
  });
  for (const path of ['scripts', 'scripts/timers', 'scripts/triggers', 'scripts/variables', 'scripts/new', 'script/EveryInput']) {
    await page.goto(`/app/#/${path}`);
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(360);
  }
});

test('plays an album from a shortcut', async ({ page }) => {
  await api(page, 'QUEUE_CLEAR');
  await page.goto('/app/#/library/albums');
  await page.getByRole('link', { name: 'Other Album' }).click();
  await page.getByRole('button', { name: 'Add Other Album to the home page' }).click();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('region', { name: 'Shortcuts' }).getByRole('button', { name: 'Other Album' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('It\'s "quoted"');
});
