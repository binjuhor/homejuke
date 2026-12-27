import type { CurrentSong } from '../api/types';
import { t } from '../i18n';

/** Addresses inside Docker of the helpers for links, as their scripts add them to the queue. */
const HELPERS = [
  { stream: /^http:\/\/nct-proxy:\d+\/stream/, key: 'url', info: '/nct-info', name: t.queue.nctSong },
  { stream: /^http:\/\/youtube-proxy:\d+\/stream/, key: 'id', info: '/youtube-info', name: t.queue.youtubeSong },
];

// The server uses the address as the title until MPD has read a name from the stream. YouTube never sends one.
const helperOf = (song: CurrentSong) => HELPERS.find(({ stream }) => stream.test(song.Title ?? ''));

/** Whether a song was added by a link, and isn't a file or a radio station. */
export const isFromLink = (uri: string) => HELPERS.some(({ stream }) => stream.test(uri));

/** Where to ask for the name of a song from a link, or null if it is known. */
export function nameSource(song: CurrentSong | undefined): string | null {
  const helper = song && helperOf(song);
  if (!helper || !song.uri || !URL.canParse(song.uri)) return null;
  const value = new URL(song.uri).searchParams.get(helper.key);
  return value && `${helper.info}?${helper.key}=${encodeURIComponent(value)}`;
}

export function songTitle(song: CurrentSong): string {
  return helperOf(song)?.name ?? (song.Title || song.webradio?.Name || song.uri?.split('/').pop() || '');
}

export function songArtist(song: CurrentSong): string {
  const artist = song.Artist?.join(', ') ?? '';
  const station = song.webradio?.Name;
  // Radio titles often hold the artist too, so name the station instead of leaving a gap.
  return artist || (station && station !== song.Title && song.Title ? station : '');
}
