import { expect, it, vi } from 'vitest';
import { loadAll, PAGE_SIZE } from '../api/pages';
import { contains, equals } from './mpd-expression';
import { parsePath, pathTo } from './router';

it.each([
  ["it's", `((any contains 'it\\'s'))`],
  ['a"b', `((any contains 'a\\"b'))`],
  ['a\\', `((any contains 'a\\\\'))`],
  ["') OR (", `((any contains '\\') OR ('))`],
  ['Bài hát', `((any contains 'Bài hát'))`],
])('escapes %s', (text, expected) => {
  expect(contains('any', text)).toBe(expected);
});

it('matches exactly', () => {
  expect(equals('Artist', 'AC/DC')).toBe("((Artist == 'AC/DC'))");
});

it.each([['folder', 'A & B/50% #1?'], ['playlist', '../x'], ['tag', 'Artist', 'Chí Phèo']])(
  'keeps names intact in addresses: %s %s',
  (...parts) => {
    expect(parsePath(pathTo(...parts))).toEqual(parts);
  },
);

it('ignores a broken address', () => {
  expect(parsePath('#/folder/%E0%A4%A')).toEqual([]);
  expect(parsePath('')).toEqual([]);
});

it('loads every page once, without relying on a total', async () => {
  const total = PAGE_SIZE * 2 + 5;
  const load = vi.fn(async (offset: number) => {
    const data = Array.from({ length: Math.min(PAGE_SIZE, total - offset) }, (_, i) => offset + i);
    return { data, offset, returnedEntities: data.length, totalEntities: -1 };
  });
  expect(await loadAll(load)).toHaveLength(total);
  expect(load).toHaveBeenCalledTimes(3);
});
