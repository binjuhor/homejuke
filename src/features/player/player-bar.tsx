import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { currentSongQuery, playerStateQuery } from '../../api/queries';
import { ActionTitle } from '../../components/action-title';
import { Cover } from '../../components/cover';
import { t } from '../../i18n';
import { PageLink, pathTo } from '../../lib/router';
import { songArtist, songTitle } from '../../lib/song-text';
import { useNamedSong } from '../songs/use-named-song';
import { ModeButtons, PlayButton, SkipButton } from './controls';
import { useElapsed } from './progress';
import { SeekBar } from './seek-bar';
import { VolumeControl } from './volume-control';

/** Phones have no room to seek here, only on the full-screen player. */
function ProgressLine() {
  const { data: state } = useQuery(playerStateQuery);
  const elapsed = useElapsed(state);
  const width = state?.totalTime ? (elapsed / state.totalTime) * 100 : 0;
  return <div className="h-0.5 bg-accent md:hidden" style={{ width: `${width}%` }} />;
}

/** Fixed to the bottom of every page, with the navigation for phones below it. */
export function PlayerBar({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const song = useNamedSong(useQuery(currentSongQuery).data);
  const hasSong = Boolean(song?.uri);
  return (
    <footer className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)]">
      {!hidden && (
        <section aria-label={t.player.label} className="max-md:border-b max-md:border-line">
          <ProgressLine />
          <div className="mx-auto flex max-w-6xl items-center gap-x-2 px-3 py-1.5 md:grid md:grid-cols-[auto_1fr_minmax(0,16rem)_10rem] md:gap-x-4 md:px-6 md:py-2">
            <div className="flex items-center gap-1 max-md:order-last">
              <div className="max-md:hidden">
                <SkipButton direction="previous" />
              </div>
              <PlayButton />
              <SkipButton direction="next" />
              <div className="hidden md:flex">
                <ModeButtons />
              </div>
            </div>
            <div className="max-md:hidden">
              <SeekBar />
            </div>
            <PageLink
              href={pathTo('playing')}
              className="flex min-w-0 items-center gap-3 rounded-lg max-md:flex-1"
            >
              <Cover uri={song?.uri} small className="size-11 rounded" />
              <span className="min-w-0 text-sm">
                <span className="block truncate font-medium">
                  <ActionTitle action={t.player.open} title={song && hasSong ? songTitle(song) : t.player.nothing} />
                </span>
                <span className="block truncate text-muted">{song ? songArtist(song) : ''}</span>
              </span>
            </PageLink>
            <VolumeControl className="hidden md:flex" />
          </div>
        </section>
      )}
      {children}
    </footer>
  );
}
