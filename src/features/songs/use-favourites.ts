import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { call } from '../../api/client';
import { favouritesQuery, loadFavourites } from '../../api/library-queries';
import { FAVOURITES } from '../../config';

async function setFavourite(uri: string, favourite: boolean): Promise<void> {
  // Positions may have changed on another device, so look them up now.
  const positions = (await loadFavourites()).filter((song) => song.uri === uri).map((song) => song.Pos);
  if (favourite && positions.length === 0) {
    await call('PLAYLIST_CONTENT_APPEND_URIS', { plist: FAVOURITES, uris: [uri] });
  } else if (!favourite && positions.length > 0) {
    await call('PLAYLIST_CONTENT_RM_POSITIONS', { plist: FAVOURITES, positions });
  }
}

export function useFavourite(uri: string) {
  const client = useQueryClient();
  const { data } = useQuery(favouritesQuery);
  const isFavourite = data?.has(uri) ?? false;
  const show = (favourite: boolean) =>
    client.setQueryData(favouritesQuery.queryKey, (known) => {
      const next = new Set(known);
      if (favourite) next.add(uri);
      else next.delete(uri);
      return next;
    });
  const toggle = useMutation({
    // One at a time: two removals at once would use each other's outdated positions.
    scope: { id: 'favourites' },
    mutationKey: ['favourites'],
    mutationFn: (favourite: boolean) => setFavourite(uri, favourite),
    onMutate: async (favourite) => {
      await client.cancelQueries({ queryKey: favouritesQuery.queryKey });
      show(favourite);
    },
    onError: (_error, favourite) => show(!favourite),
    onSettled: () => {
      // Refreshing before the others are saved would make their hearts flip back.
      if (client.isMutating({ mutationKey: ['favourites'] }) > 1) return;
      void client.invalidateQueries({ queryKey: favouritesQuery.queryKey });
      void client.invalidateQueries({ queryKey: ['playlist-songs', FAVOURITES] });
      void client.invalidateQueries({ queryKey: ['playlists'] });
    },
  });
  return { isFavourite, ready: data !== undefined, toggle: () => toggle.mutate(!isFavourite) };
}
