import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { call } from '../../api/client';
import { serverInfoQuery } from '../../api/queries';
import type { SongDetails } from '../../api/types';
import { Cover } from '../../components/cover';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { formatTime, formatTimestamp } from '../../lib/format-time';
import { PageLink, pathTo } from '../../lib/router';
import { songArtist, songTitle } from '../../lib/song-text';
import { CollectionHeader } from '../library/collection-header';
import { Facts } from '../settings/facts';
import { DownloadButton } from '../songs/download';
import { EditNameButton } from '../songs/edit-name';
import { FavouriteButton, PlaylistButton } from '../songs/song-buttons';
import { Lyrics } from './lyrics-view';

const text = t.songDetails;
const STARS = [1, 2, 3, 4, 5];

/** myMPD counts in half stars, from 0 to 10. */
function Rating({ uri, rating }: { uri: string; rating: number }) {
  const client = useQueryClient();
  const rate = useMutation({
    mutationFn: (stars: number) => call('RATING', { uri, type: 'song', rating: stars * 2 }),
    onSettled: () => client.invalidateQueries({ queryKey: ['song', uri] }),
  });
  const current = Math.round(rating / 2);
  return (
    <div role="group" aria-label={text.rating} className="mb-6 -ml-2 flex">
      {STARS.map((stars) => (
        <button
          key={stars}
          type="button"
          aria-pressed={stars === current}
          // Choosing the same number again removes the rating.
          aria-label={stars === current ? text.unrate : text.rate(stars)}
          disabled={rate.isPending}
          onClick={() => rate.mutate(stars === current ? 0 : stars)}
          className={`grid size-11 place-items-center rounded-full ${stars <= current ? 'text-accent' : 'text-muted'}`}
        >
          <Star size={22} fill={stars <= current ? 'currentColor' : 'none'} aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** Tags that are shown elsewhere on the page, or mean nothing to people. */
const HIDDEN_TAGS = /^(Title|Artist|Album|Name|MUSICBRAINZ_.*)$/;

function factsOf(song: SongDetails, tags: string[]): (readonly [string, string | number])[] {
  const { AudioFormat: audio } = song;
  const facts: (readonly [string, string | number | undefined])[] = [
    ...tags
      .filter((tag) => !HIDDEN_TAGS.test(tag))
      .map((tag) => {
        const value = song[tag];
        return [tag, Array.isArray(value) ? value.join(', ') : String(value ?? '')] as const;
      }),
    [text.length, song.Duration > 0 ? formatTime(song.Duration) : undefined],
    [text.format, audio && audio.sampleRate > 0 ? text.audioFormat(audio.sampleRate, audio.bits, audio.channels) : undefined],
    [text.added, song.Added ? formatTimestamp(song.Added) : undefined],
    [text.playCount, song.playCount],
    [text.skipCount, song.skipCount],
    [text.lastPlayed, song.lastPlayed ? formatTimestamp(song.lastPlayed) : undefined],
    [text.file, song.uri],
  ];
  return facts.filter((fact): fact is readonly [string, string | number] => fact[1] !== undefined && fact[1] !== '');
}

function Comments({ uri }: { uri: string }) {
  const { data } = useQuery({
    queryKey: ['song-comments', uri],
    queryFn: async () => Object.entries((await call('SONG_COMMENTS', { uri })).data),
    staleTime: 60_000,
  });
  if (!data?.length) return null;
  return (
    <section aria-label={text.comments}>
      <h2 className="mb-3 text-lg font-semibold">{text.comments}</h2>
      <Facts facts={data} />
    </section>
  );
}

export function SongPage({ uri }: { uri: string }) {
  const query = useQuery({ queryKey: ['song', uri], queryFn: () => call('SONG_DETAILS', { uri }), staleTime: 0 });
  const { data: server } = useQuery(serverInfoQuery);
  const song = query.data;
  if (!song) return <QueryStatus query={query} isEmpty={false} />;
  const title = songTitle(song);
  const artists = (song.Artist ?? []).filter(Boolean);
  return (
    <>
      <CollectionHeader
        title={title}
        subtitle={songArtist(song)}
        cover={<Cover uri={uri} className="aspect-square w-40 rounded-lg" />}
        add={(play) => call('QUEUE_APPEND_URIS', { uris: [uri], play })}
      >
        <FavouriteButton uri={uri} title={title} />
        <PlaylistButton uri={uri} title={title} />
        <EditNameButton song={song} />
        <DownloadButton uri={uri} title={title} />
      </CollectionHeader>
      <div className="grid gap-x-10 px-2 md:grid-cols-2">
        <div>
          {server?.hasStickers && <Rating uri={uri} rating={song.rating ?? 0} />}
          <ul className="mb-6 flex flex-wrap gap-x-4 gap-y-1 text-sm text-accent">
            {song.AlbumId && song.Album && (
              <li>
                <PageLink href={pathTo('album', song.AlbumId)} className="inline-flex min-h-9 items-center underline">
                  {text.goToAlbum(song.Album)}
                </PageLink>
              </li>
            )}
            {artists.map((artist) => (
              <li key={artist}>
                <PageLink href={pathTo('tag', 'Artist', artist)} className="inline-flex min-h-9 items-center underline">
                  {text.goToArtist(artist)}
                </PageLink>
              </li>
            ))}
            {song.bookletPath && (
              <li>
                <a
                  href={song.bookletPath.split('/').map(encodeURIComponent).join('/')}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-9 items-center underline"
                >
                  {text.booklet}
                </a>
              </li>
            )}
          </ul>
          <Facts facts={factsOf(song, server?.tags ?? [])} />
          <Comments uri={uri} />
        </div>
        <Lyrics uri={uri} />
      </div>
    </>
  );
}
