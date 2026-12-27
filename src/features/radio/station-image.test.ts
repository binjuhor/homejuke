import { expect, test } from 'vitest';
import { imageUrl } from './station-image';

test('only loads pictures', () => {
  expect(imageUrl('https://example.com/a.png')).toBe('/proxy-covercache?uri=https%3A%2F%2Fexample.com%2Fa.png');
  expect(imageUrl('mine.webp')).toBe('/pics/thumbs/mine.webp');
  expect(imageUrl('/pics/thumbs/mine.webp')).toBe('/pics/thumbs/mine.webp');
  for (const other of ['/script/default/Mark', '/pics/../script/default/Mark', '/pics/%2e%2e/script/x', '//example.com/pics/a.png', '/logout']) {
    expect(imageUrl(other), other).toBe('');
  }
});
