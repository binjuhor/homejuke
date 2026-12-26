import type { CurrentSong } from '../api/types';

export function songTitle(song: CurrentSong): string {
  return song.Title || song.uri?.split('/').pop() || '';
}

export function songArtist(song: CurrentSong): string {
  return song.Artist?.join(', ') ?? '';
}
