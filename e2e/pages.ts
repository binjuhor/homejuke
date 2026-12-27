import type { Page } from '@playwright/test';
import { api } from './api';

export const PAGES = [
  '', 'playing', 'search/First', 'library/playlists', 'library/albums', 'library/folders', 'playlist/Favourites',
  'radio', 'scripts', 'scripts/timers', 'script/EveryInput', 'song/one.mp3', 'settings', 'settings/jukebox',
  'settings/outputs', 'settings/library', 'settings/server', 'settings/about',
];

/** Starts with two songs in the queue, the first one playing. */
export async function playTwoSongs(page: Page): Promise<void> {
  await api(page, 'PLAYER_STOP');
  await api(page, 'QUEUE_CLEAR');
  await api(page, 'QUEUE_APPEND_URIS', { uris: ['one.mp3', 'two.mp3'], play: true });
}

export async function open(page: Page, path: string): Promise<void> {
  await page.goto(`/app/#/${path}`);
  await page.waitForLoadState('networkidle');
}
