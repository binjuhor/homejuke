import { expect, it } from 'vitest';
import { isFromLink, nameSource, songTitle } from './song-text';

const nct = 'http://nct-proxy:5000/stream?url=https%3A%2F%2Fwww.nct.vn%2Fsong%2Fabc';
const youtube = 'http://youtube-proxy:5000/stream?id=dQw4w9WgXcQ';

it('knows where to ask for the names of songs from links', () => {
  expect(nameSource({ uri: nct, Title: nct })).toBe('/nct-info?url=https%3A%2F%2Fwww.nct.vn%2Fsong%2Fabc');
  expect(nameSource({ uri: youtube, Title: youtube })).toBe('/youtube-info?id=dQw4w9WgXcQ');
  expect(nameSource({ uri: youtube, Title: 'Known' })).toBeNull();
  expect(nameSource({ uri: 'one.mp3', Title: 'One' })).toBeNull();
  expect(nameSource(undefined)).toBeNull();
});

it('never shows an address of a helper as the title', () => {
  expect(songTitle({ uri: youtube, Title: youtube })).toBe('YouTube video');
  expect(songTitle({ uri: nct, Title: 'Known' })).toBe('Known');
  expect(songTitle({ uri: 'folder/one.mp3' })).toBe('one.mp3');
});

it('tells songs from links apart from files and stations', () => {
  expect([nct, youtube].map(isFromLink)).toEqual([true, true]);
  expect(['one.mp3', 'https://example.com/stream?id=dQw4w9WgXcQ'].map(isFromLink)).toEqual([false, false]);
});
