import { type ComponentProps, useSyncExternalStore } from 'react';
import { savePosition } from './scroll-memory';

// Pages live after the "#", so the server never sees names of folders and playlists.

export function pathTo(...parts: string[]): string {
  return `#/${parts.map(encodeURIComponent).join('/')}`;
}

export function parsePath(hash: string): string[] {
  try {
    return hash.replace(/^#?\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return []; // Malformed encoding, for example from a link that was cut off.
  }
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

export function useHash(): string {
  return useSyncExternalStore(subscribe, () => window.location.hash);
}

export function navigate(href: string, { replace = false } = {}): void {
  if (replace) {
    replacing = href !== window.location.hash;
    window.location.replace(href);
  } else {
    savePosition();
    window.location.hash = href;
  }
}

/** Link to another page, starting at its top. */
export function PageLink({ onClick, ...props }: ComponentProps<'a'>) {
  return (
    <a
      {...props}
      onClick={(event) => {
        onClick?.(event);
        const newTab = event.metaKey || event.ctrlKey || event.shiftKey;
        if (event.defaultPrevented || newTab) return;
        const toTop = () => window.scrollTo(0, 0);
        if (event.currentTarget.hash === window.location.hash) toTop();
        else {
          savePosition();
          window.addEventListener('hashchange', toTop, { once: true });
        }
      }}
    />
  );
}

// Each history entry knows how many pages of this app come before it.
let depth: number = window.history.state?.depth ?? 0;
let replacing = false;

function rememberDepth(): void {
  window.history.replaceState({ ...window.history.state, depth }, '');
}
rememberDepth();
window.addEventListener('hashchange', () => {
  const known: number | undefined = window.history.state?.depth;
  depth = known ?? (replacing ? depth : depth + 1);
  replacing = false;
  if (known === undefined) rememberDepth();
});

/** Returns to the page before, or to the start page if that would leave the app. */
export function goBack(): void {
  if (depth > 0) window.history.back();
  else navigate('#/', { replace: true });
}
