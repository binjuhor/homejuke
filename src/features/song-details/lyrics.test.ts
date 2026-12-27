import { expect, test } from 'vitest';
import { currentLine, parseSyncedLyrics } from './lyrics';

test('reads times, repeated lines and the offset', () => {
  const lines = parseSyncedLyrics('[ti:Test]\r\n[00:02.50]Paper boats\r\n[00:01.00][01:05:25]Row <00:01.50>again\r\n');
  expect(lines).toEqual([
    { time: 1, text: 'Row again' },
    { time: 2.5, text: 'Paper boats' },
    { time: 65.25, text: 'Row again' },
  ]);
  expect(parseSyncedLyrics('[offset:+500]\n[00:02.00]Early')).toEqual([{ time: 1.5, text: 'Early' }]);
});

test('finds the line being sung', () => {
  const lines = parseSyncedLyrics('[00:01.00]One\n[00:03.00]Two');
  expect([0, 1, 2.9, 3, 99].map((time) => currentLine(lines, time))).toEqual([-1, 0, 0, 1, 1]);
});
