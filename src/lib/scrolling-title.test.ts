import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scrollTitle, titleAt } from './scrolling-title';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('moves a title along and starts again', () => {
  expect(titleAt('Đêm 🎵 A', 0)).toBe('Đêm 🎵 A ·');
  expect(titleAt('Đêm 🎵 A', 4)).toBe('🎵 A · Đêm');
  expect(titleAt('Đêm 🎵 A', 10)).toBe(titleAt('Đêm 🎵 A', 0));
});

it('rests on the full title, moves, and can be stopped', () => {
  const title = 'A song with a long name · Somebody · HomeJuke';
  const stop = scrollTitle(title, true);
  vi.advanceTimersByTime(2900);
  expect(document.title).toBe(title);
  vi.advanceTimersByTime(600);
  expect(document.title).toMatch(/^song with/);
  stop();
  const stopped = document.title;
  vi.advanceTimersByTime(10_000);
  expect(document.title).toBe(stopped);
});

it('leaves short titles and paused songs alone', () => {
  for (const [title, moves] of [['HomeJuke', true], ['A song with a long name · HomeJuke', false]] as const) {
    scrollTitle(title, moves);
    vi.advanceTimersByTime(10_000);
    expect(document.title).toBe(title);
  }
});
