import type { CurrentSong } from '../api/types';
import { t } from '../i18n';

/** The proxy's address inside Docker, as PlayNCT adds it to the queue. */
const NCT_STREAM = /^http:\/\/nct-proxy:\d+\/stream/;

/** The NCT link or ID behind a song whose name myMPD doesn't know yet, or null. */
export function unnamedNctSong(song: CurrentSong | undefined): string | null {
  if (!song?.uri || !NCT_STREAM.test(song.Title ?? '') || !URL.canParse(song.uri)) return null;
  return new URL(song.uri).searchParams.get('url');
}

export function songTitle(song: CurrentSong): string {
  // myMPD uses the address as the title until a stream has been played once.
  if (NCT_STREAM.test(song.Title ?? '')) return t.queue.nctSong;
  return song.Title || song.webradio?.Name || song.uri?.split('/').pop() || '';
}

export function songArtist(song: CurrentSong): string {
  const artist = song.Artist?.join(', ') ?? '';
  const station = song.webradio?.Name;
  // Radio titles often hold the artist too, so name the station instead of leaving a gap.
  return artist || (station && station !== song.Title && song.Title ? station : '');
}
