import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { call } from '../../api/client';
import { playerStateQuery } from '../../api/queries';
import { showToast } from '../../components/toasts';
import { navigate, parsePath, pathTo } from '../../lib/router';
import { togglePlay } from './controls';
import { elapsedAt } from './progress';

/** Single keys can get in the way of speech input and other tools, so people can turn them off. */
const STORAGE_KEY = 'homejuke-keyboard';
const SEEK_SECONDS = 10;
const listeners = new Set<() => void>();

const isOn = () => localStorage.getItem(STORAGE_KEY) !== 'off';

export function setKeyboardOn(on: boolean): void {
  if (on) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, 'off');
  listeners.forEach((listener) => listener());
}

export function useKeyboardOn(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, isOn);
}

/** Leaves keys alone where they already do something, such as typing or pressing a focused button. */
function isTaken({ target, ctrlKey, metaKey, altKey, defaultPrevented }: KeyboardEvent, key: string): boolean {
  if (ctrlKey || metaKey || altKey || defaultPrevented || document.querySelector('dialog[open]')) return true;
  const element = target instanceof HTMLElement ? target : null;
  if (element?.closest('input:not([type=range], [type=checkbox], [type=radio]), textarea, select, [contenteditable], [data-typing]')) return true;
  return key === ' ' && element?.closest('button, a, summary, input:not([type=range]), [role=button]') != null;
}

function openSearch(): void {
  if (parsePath(window.location.hash)[0] !== 'search') navigate(pathTo('search'));
  else document.querySelector<HTMLInputElement>('main input[type=search]')?.select();
}

export function useKeyboard(): void {
  const client = useQueryClient();
  const on = useKeyboardOn();
  useEffect(() => {
    if (!on) return;
    const seekBy = async (seconds: number) => {
      const state = client.getQueryData(playerStateQuery.queryKey);
      if (!state?.totalTime) return;
      const seek = Math.round(Math.min(Math.max(elapsedAt(state, Date.now()) + seconds, 0), state.totalTime - 1));
      // Before the request, so that pressing the key again continues from here.
      client.setQueryData(playerStateQuery.queryKey, { ...state, elapsedTime: seek, receivedAt: Date.now() });
      await call('PLAYER_SEEK_CURRENT', { seek, relative: false }).catch((error: Error) => {
        void client.invalidateQueries({ queryKey: playerStateQuery.queryKey });
        throw error;
      });
    };
    const actions: Record<string, () => Promise<unknown> | void> = {
      ' ': () => togglePlay(client.getQueryData(playerStateQuery.queryKey)?.state),
      n: () => call('PLAYER_NEXT'),
      p: () => call('PLAYER_PREV'),
      j: () => seekBy(-SEEK_SECONDS),
      l: () => seekBy(SEEK_SECONDS),
      '/': openSearch,
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!Object.hasOwn(actions, key) || isTaken(event, key)) return;
      event.preventDefault();
      if (event.repeat) return;
      void Promise.resolve(actions[key]!()).catch((error: Error) => showToast(error.message, 'error'));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [client, on]);
}
