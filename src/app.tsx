import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { call } from './api/client';
import { applyEvent, refreshAll, syncAll, syncState } from './api/live-updates';
import { currentSongQuery, optionsQuery, playerStateQuery } from './api/queries';
import { openSocket } from './api/socket';
import { AdminOnly } from './components/admin-only';
import { ErrorBoundary } from './components/error-boundary';
import { MainNav, type MainPage } from './components/main-nav';
import { Toasts } from './components/toasts';
import { UserMenu } from './components/user-menu';
import { APP_NAME } from './config';
import { AddLink } from './features/add-link/add-link';
import { Shortcuts } from './features/home/shortcuts';
import { Widgets } from './features/home/widgets';
import { AlbumPage, FolderPage, TagPage } from './features/library/detail-pages';
import { LibraryPage } from './features/library/library-page';
import { SearchPage } from './features/library/search-page';
import { NowPlaying } from './features/player/now-playing';
import { useKeyboard } from './features/player/keyboard';
import { PlayerBar } from './features/player/player-bar';
import { PlayingPage } from './features/player/playing-page';
import { PlaylistPage } from './features/playlists/playlist-page';
import { Queue } from './features/queue/queue';
import { RadioPage } from './features/radio/radio-page';
import { ScriptForm } from './features/scripts/script-form';
import { ImportListPage, ImportScriptPage } from './features/scripts/import-pages';
import { EditScriptPage, NewScriptPage } from './features/scripts/script-editor';
import { ScriptsPage } from './features/scripts/scripts-page';
import { SettingsPage } from './features/settings/settings-page';
import { SongPage } from './features/song-details/song-page';
import { useNamedSong } from './features/songs/use-named-song';
import { t } from './i18n';
import { PageLink, parsePath, useHash } from './lib/router';
import { scrollTitle } from './lib/scrolling-title';
import { songArtist, songTitle } from './lib/song-text';

const SYNC_MS = 3_000;
const LENGTH_CHECKS_MS = [400, 1_000, 2_000, 4_000, 7_000];

/** Keeps the query cache in step with the server. Returns whether it is connected. */
function useLiveUpdates(): boolean {
  const client = useQueryClient();
  const [connected, setConnected] = useState(true);
  useEffect(
    () =>
      openSocket({
        onEvent: (event) => applyEvent(client, event),
        onOpen: () => {
          setConnected(true);
          void refreshAll(client);
        },
        onClose: () => setConnected(false),
        // Browsers hide why a socket was refused. A normal request redirects to login if needed.
        onRefused: () => void call('PLAYER_STATE').catch(() => {}),
      }),
    [client],
  );
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void syncAll(client);
    }, SYNC_MS);
    return () => clearInterval(timer);
  }, [client]);
  return connected;
}

/** A stream's length is only known shortly after it starts, and myMPD sends no event for it. */
function useStreamLength(): void {
  const client = useQueryClient();
  const { data: state } = useQuery(playerStateQuery);
  const unknown = state?.state === 'play' && state.totalTime === 0;
  const songId = state?.currentSongId;
  useEffect(() => {
    if (!unknown) return;
    const timers = LENGTH_CHECKS_MS.map((ms) => setTimeout(() => void syncState(client), ms));
    return () => timers.forEach(clearTimeout);
  }, [client, unknown, songId]);
}

function useDocumentTitle(): void {
  const { data: state } = useQuery(playerStateQuery);
  const song = useNamedSong(useQuery(currentSongQuery).data);
  const playing = state?.state === 'play' && song?.uri;
  const title = playing ? [songTitle(song), songArtist(song), APP_NAME].filter(Boolean).join(' · ') : APP_NAME;
  useEffect(() => scrollTitle(title, Boolean(playing)), [title, playing]);
}

function Home() {
  return (
    <>
      <Shortcuts />
      <NowPlaying />
      <Widgets />
      <Queue />
    </>
  );
}

function scriptPage(page: 'scripts' | 'script', first?: string, second?: string): ReactNode {
  let editor: ReactNode;
  if (page === 'script' && first) editor = <EditScriptPage key={first} name={first} />;
  else if (first === 'new') editor = <NewScriptPage />;
  else if (first === 'import') editor = second ? <ImportScriptPage key={second} file={second} /> : <ImportListPage />;
  return editor ? <AdminOnly>{editor}</AdminOnly> : <ScriptsPage tab={first} />;
}

function pageFor([page, first, second]: string[]): { section: MainPage | 'settings'; content: ReactNode } {
  if (page === 'search') return { section: 'search', content: <SearchPage text={first ?? ''} /> };
  if (page === 'scripts' || page === 'script') return { section: 'scripts', content: scriptPage(page, first, second) };
  if (page === 'playing') return { section: 'home', content: <PlayingPage /> };
  if (page === 'radio') return { section: 'radio', content: <RadioPage tab={first} /> };
  if (page === 'settings') return { section: 'settings', content: <SettingsPage tab={first} /> };
  if (page === 'song' && first) return { section: 'library', content: <SongPage key={first} uri={first} /> };
  if (page === 'library') return { section: 'library', content: <LibraryPage tab={first} /> };
  if (page === 'album' && first) return { section: 'library', content: <AlbumPage key={first} id={first} /> };
  if (page === 'folder' && first) return { section: 'library', content: <FolderPage key={first} path={first} /> };
  if (page === 'playlist' && first) return { section: 'library', content: <PlaylistPage key={first} name={first} /> };
  if (page === 'tag' && (first === 'Artist' || first === 'Genre') && second) {
    return { section: 'library', content: <TagPage key={second} tag={first} value={second} /> };
  }
  return { section: 'home', content: <Home /> };
}

export function App() {
  const hash = useHash();
  const path = parsePath(hash);
  const { section, content } = pageFor(path);
  const playing = path[0] === 'playing';
  const connected = useLiveUpdates();
  const { data: options } = useQuery(optionsQuery);
  useStreamLength();
  useDocumentTitle();
  useKeyboard();
  const problem = !connected
    ? t.connection.reconnecting
    : options?.mpdConnected === false
      ? t.connection.playerOffline
      : null;
  return (
    <>
      <header className="sticky top-0 z-20 border-b border-line bg-canvas">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 md:px-6">
          <PageLink href="#/" className="flex h-10 items-center gap-2 text-lg font-bold">
            <img src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" className="size-7" />
            {APP_NAME}
          </PageLink>
          <MainNav current={section} place="top" />
          <UserMenu />
        </div>
        <div role="status">
          {problem && <p className="bg-accent px-4 py-2 text-center text-sm text-on-accent">{problem}</p>}
        </div>
      </header>
      <main className="mx-auto max-w-6xl pb-44 md:px-6 md:pb-32">
        {/* Stays in place on other pages, so a download in progress isn't forgotten. */}
        <div hidden={section !== 'home' || playing}>
          <AddLink />
        </div>
        <ErrorBoundary page={hash}>
          {section === 'home' && !playing ? content : <div className="py-6 max-md:px-2">{content}</div>}
        </ErrorBoundary>
      </main>
      <PlayerBar hidden={playing}>
        <MainNav current={section} place="bottom" />
      </PlayerBar>
      <ScriptForm />
      <Toasts />
    </>
  );
}
