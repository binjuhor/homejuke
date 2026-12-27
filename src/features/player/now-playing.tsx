import { useQuery } from '@tanstack/react-query';
import { currentSongQuery, playerStateQuery } from '../../api/queries';
import { Cover, hueStyle } from '../../components/cover';
import { t } from '../../i18n';
import { songArtist, songTitle } from '../../lib/song-text';
import { DownloadButton } from '../songs/download';
import { EditNameButton } from '../songs/edit-name';
import { DetailsLink, FavouriteButton, PlaylistButton } from '../songs/song-buttons';
import { useNamedSong } from '../songs/use-named-song';
import { ModeButtons, PlayButton } from './controls';
import { VolumeControl } from './volume-control';

const stateLabel = { play: t.player.nowPlaying, pause: t.player.paused, stop: t.player.stopped, unknown: '' };

export function NowPlaying() {
  const { data: state } = useQuery(playerStateQuery);
  const song = useNamedSong(useQuery(currentSongQuery).data);
  const hasSong = Boolean(song?.uri);
  return (
    <section
      aria-label={t.player.nowPlaying}
      style={hueStyle(song?.uri ?? '')}
      className="song-gradient flex flex-col-reverse gap-6 p-5 text-white sm:p-8 md:flex-row md:justify-between md:rounded-xl"
    >
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-6">
        <div className="flex items-start gap-4">
          <PlayButton large />
          <div className="min-w-0 pt-1">
            <p className="mb-2 text-sm text-white/80">{state && hasSong ? stateLabel[state.state] : ''}</p>
            <h1 className="text-2xl font-bold text-balance break-words sm:text-3xl">
              {song && hasSong ? songTitle(song) : t.player.nothing}
            </h1>
            <p className="mt-2 break-words text-white/85">
              {song && hasSong ? [songArtist(song), song.Album].filter(Boolean).join(' · ') : t.player.nothingHint}
            </p>
            {song?.uri && (
              <div className="mt-3 -ml-2 flex">
                <FavouriteButton uri={song.uri} title={songTitle(song)} className="text-white hover:text-white" />
                <PlaylistButton uri={song.uri} title={songTitle(song)} className="text-white hover:text-white" />
                <EditNameButton song={song} className="text-white hover:text-white" />
                <DownloadButton uri={song.uri} title={songTitle(song)} className="text-white hover:text-white" />
                <DetailsLink uri={song.uri} title={songTitle(song)} className="text-white" />
              </div>
            )}
          </div>
        </div>
        {/* The player bar has no room for these on small screens. */}
        <div className="flex items-center gap-2 rounded-full bg-raised px-2 text-ink md:hidden">
          <ModeButtons />
          <VolumeControl className="flex min-w-0 flex-1 pr-3" />
        </div>
      </div>
      <Cover uri={song?.uri} className="aspect-square w-52 self-center rounded-lg shadow-2xl md:w-60" />
    </section>
  );
}
