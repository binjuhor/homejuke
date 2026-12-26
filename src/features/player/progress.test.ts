import { expect, it } from 'vitest';
import type { TimedPlayerState } from '../../api/types';
import { formatTime } from '../../lib/format-time';
import { repeatMode } from './controls';
import { elapsedAt } from './progress';

const state: TimedPlayerState = {
  state: 'play',
  volume: 50,
  elapsedTime: 10,
  totalTime: 100,
  currentSongId: 1,
  queueLength: 1,
  queueVersion: 1,
  lastError: '',
  receivedAt: 1000,
};

it.each([
  ['advances while playing', state, 6000, 15],
  ['stands still while paused', { ...state, state: 'pause' as const }, 6000, 10],
  ['stops at the end of the song', state, 999_000, 100],
  ['keeps counting when the length is unknown', { ...state, totalTime: 0 }, 201_000, 210],
  ['never goes back when the clock does', state, 0, 10],
])('%s', (_name, input, now, expected) => {
  expect(elapsedAt(input, now)).toBe(expected);
});

it('formats times', () => {
  expect([0, 65.9, 3665, -1].map(formatTime)).toEqual(['0:00', '1:05', '1:01:05', '0:00']);
});

it('derives the repeat mode', () => {
  const options = { mpdConnected: true };
  expect(repeatMode({ ...options })).toBe('off');
  expect(repeatMode({ ...options, repeat: true, single: '0' })).toBe('all');
  expect(repeatMode({ ...options, repeat: true, single: '1' })).toBe('one');
});
