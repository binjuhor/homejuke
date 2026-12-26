import { expect, it } from 'vitest';
import { parseLink } from './parse-link';

const video = { provider: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };

it.each([
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', video],
  ['https://music.youtube.com/watch?list=abc&v=dQw4w9WgXcQ', video],
  [' youtu.be/dQw4w9WgXcQ?si=abc ', video],
  ['https://youtube.com/shorts/dQw4w9WgXcQ', video],
  ['https://www.youtube.com/playlist?list=PL123', { problem: 'notVideo' }],
  ['https://www.youtube.com/watch?v=$(touch x)', { problem: 'notLink' }],
  ['https://youtu.be/`id`', { problem: 'notVideo' }],
  ['https://www.nct.vn/song/vflEoeykV9Uj', { provider: 'nct', url: 'https://www.nct.vn/song/vflEoeykV9Uj' }],
  [
    'https://www.nhaccuatui.com/playlist/a.b.html',
    { provider: 'nct', url: 'https://www.nhaccuatui.com/playlist/a.b.html' },
  ],
  ['https://www.nhaccuatui.com/', { problem: 'notNctMusic' }],
  ['https://nct.vn.evil.com/song/x', { problem: 'unsupported' }],
  ['https://fakenct.vn/song/x', { problem: 'unsupported' }],
  ['https://youtube.com@evil.com/watch?v=dQw4w9WgXcQ', { problem: 'unsupported' }],
  ['hello', { problem: 'notLink' }],
  ['some song name', { problem: 'notLink' }],
  ['javascript:alert(1)', { problem: 'notLink' }],
  ['', { problem: 'notLink' }],
])('%s', (text, expected) => {
  expect(parseLink(text)).toEqual(expected);
});
