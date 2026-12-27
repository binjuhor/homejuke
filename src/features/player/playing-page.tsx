import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { currentSongQuery } from '../../api/queries';
import { Cover } from '../../components/cover';
import { IconButton } from '../../components/icon-button';
import { t } from '../../i18n';
import { goBack } from '../../lib/router';
import { songArtist, songTitle } from '../../lib/song-text';
import { DownloadButton } from '../songs/download';
import { EditNameButton } from '../songs/edit-name';
import { DetailsLink, FavouriteButton, PlaylistButton } from '../songs/song-buttons';
import { useNamedSong } from '../songs/use-named-song';
import { ModeButtons, PlayButton, SkipButton } from './controls';
import { SeekBar } from './seek-bar';
import { VolumeControl } from './volume-control';

/** The player on its own page, with room for every control on a phone. */
export function PlayingPage() {
  const song = useNamedSong(useQuery(currentSongQuery).data);
  const title = song?.uri ? songTitle(song) : t.player.nothing;
  return (
    <section
      aria-label={t.player.nowPlaying}
      className="mx-auto flex min-h-[calc(100dvh-9rem-env(safe-area-inset-bottom))] max-w-md flex-col items-center justify-evenly gap-3 px-4 py-2"
    >
      <div className="flex w-full items-center text-muted">
        <IconButton icon={ChevronDown} size={26} label={t.player.close} onClick={goBack} className="mr-auto" />
        {song?.uri && (
          <>
            <FavouriteButton uri={song.uri} title={title} />
            <PlaylistButton uri={song.uri} title={title} />
            <EditNameButton song={song} />
            <DownloadButton uri={song.uri} title={title} />
            <DetailsLink uri={song.uri} title={title} />
          </>
        )}
      </div>
      <Cover
        uri={song?.uri}
        className="aspect-square w-[min(100%,max(10rem,100dvh-30rem))] rounded-xl shadow-2xl"
      />
      <div className="w-full text-center">
        <h1 className="line-clamp-2 text-2xl font-bold text-balance break-words">{title}</h1>
        <p className="mt-1 break-words text-muted">
          {song?.uri ? [songArtist(song), song.Album].filter(Boolean).join(' · ') : t.player.nothingHint}
        </p>
      </div>
      <SeekBar />
      <div className="flex items-center gap-3">
        <ModeButtons>
          <SkipButton direction="previous" />
          <PlayButton large />
          <SkipButton direction="next" />
        </ModeButtons>
      </div>
      <VolumeControl className="flex w-full" />
    </section>
  );
}
