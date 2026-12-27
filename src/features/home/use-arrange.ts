import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { call } from '../../api/client';
import type { HomeIcon } from '../../api/types';
import { checkPosition, homeIconsQuery } from './home-icons';

/** Something on the home page. Shortcuts and widgets share one list, so positions count both. */
export interface HomeEntry {
  icon: HomeIcon;
  position: number;
  /** Start of the IDs of its buttons. */
  id: string;
}

// Very old icons have no type.
const isWidget = (icon: HomeIcon) => icon.type?.startsWith('widget') ?? false;

/** The shortcuts or widgets of the home page, and a way to move and remove them. */
export function useArrange(kind: 'shortcut' | 'widget') {
  const client = useQueryClient();
  const { data = [] } = useQuery(homeIconsQuery);
  // Moving an entry rebuilds its buttons, which would leave keyboard users at the top of the page.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [data]);
  const change = useMutation({
    mutationFn: async ({ icon, from, to }: { icon: HomeIcon; from: number; to: number | null; focus: string }) => {
      await checkPosition(icon, from);
      await (to === null ? call('HOME_ICON_RM', { pos: from }) : call('HOME_ICON_MOVE', { from, to }));
    },
    onSuccess: (_result, { focus }) => {
      focusNext.current = focus;
    },
    onSettled: () => client.invalidateQueries({ queryKey: homeIconsQuery.queryKey }),
  });
  const entries = data
    .map((icon, position): HomeEntry => ({ icon, position, id: `${kind}-${position}` }))
    .filter(({ icon }) => isWidget(icon) === (kind === 'widget'));
  /** Moves an entry in front of position `to`, or removes it, then focuses the element with ID `focus`. */
  const move = ({ icon, position }: HomeEntry, to: number | null, focus: string) => {
    // One change at a time, since each one shifts the positions of the others.
    if (!change.isPending) change.mutate({ icon, from: position, to, focus });
  };
  return { entries, move };
}
