import { useQuery } from '@tanstack/react-query';
import { currentSongQuery } from '../../api/queries';
import { Cover } from '../../components/cover';
import { t } from '../../i18n';
import { songArtist, songTitle } from '../../lib/song-text';
import { useNamedSong } from '../songs/use-named-song';
import { ModeButtons, PlayButton, SkipButton } from './controls';
import { SeekBar } from './seek-bar';
import { VolumeControl } from './volume-control';

export function PlayerBar() {
  const song = useNamedSong(useQuery(currentSongQuery).data);
  const hasSong = Boolean(song?.uri);
  return (
    <footer
      aria-label={t.player.label}
      role="region"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto grid max-w-6xl grid-cols-[1fr_auto] items-center gap-x-4 px-3 py-2 md:grid-cols-[auto_1fr_minmax(0,16rem)_10rem] md:px-6">
        <div className="col-start-2 row-start-1 flex items-center gap-1 md:col-start-1">
          <SkipButton direction="previous" />
          <PlayButton />
          <SkipButton direction="next" />
          <div className="hidden md:flex">
            <ModeButtons />
          </div>
        </div>
        <div className="col-span-2 row-start-2 md:col-span-1 md:col-start-2 md:row-start-1">
          <SeekBar />
        </div>
        <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-3 md:col-start-3">
          <Cover uri={song?.uri} small className="size-11 rounded" />
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{song && hasSong ? songTitle(song) : t.player.nothing}</p>
            <p className="truncate text-muted">{song ? songArtist(song) : ''}</p>
          </div>
        </div>
        <VolumeControl className="hidden md:col-start-4 md:flex" />
      </div>
    </footer>
  );
}
