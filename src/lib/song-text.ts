import type { CurrentSong } from '../api/types';
import { t } from '../i18n';

const NCT_STREAM = /^http:\/\/nct-proxy:\d+\/stream/;

export function songTitle(song: CurrentSong): string {
  // myMPD uses the address as the title until a stream has been played once.
  if (NCT_STREAM.test(song.Title ?? '')) return t.queue.nctSong;
  return song.Title || song.uri?.split('/').pop() || '';
}

export function songArtist(song: CurrentSong): string {
  return song.Artist?.join(', ') ?? '';
}
