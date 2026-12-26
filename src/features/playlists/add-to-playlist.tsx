import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { call } from '../../api/client';
import { playlistsQuery } from '../../api/library-queries';
import { Dialog, fieldClass } from '../../components/dialog';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';

interface Props {
  uri: string;
  title: string;
  onClose: () => void;
}

export function AddToPlaylist({ uri, title, onClose }: Props) {
  const client = useQueryClient();
  const { data = [] } = useQuery(playlistsQuery);
  const editable = data.filter((playlist) => playlist.Type === 'plist');
  // "" stands for a new playlist. Until the user chooses, offer the first existing one.
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = chosen ?? editable[0]?.uri ?? '';
  const add = useMutation({
    mutationFn: (plist: string) => call('PLAYLIST_CONTENT_APPEND_URIS', { plist, uris: [uri] }),
    onSuccess: (_result, plist) => {
      showToast(t.playlist.added(title, plist));
      for (const key of ['playlists', 'playlist-songs', 'favourites']) void client.invalidateQueries({ queryKey: [key] });
    },
  });
  return (
    <Dialog
      title={t.song.addToPlaylist(title)}
      confirmLabel={t.playlist.add}
      onClose={onClose}
      onConfirm={(form) => add.mutate(selected || String(form.get('name')).trim())}
    >
      <label className="text-sm">
        {t.playlist.choose}
        <select value={selected} onChange={(event) => setChosen(event.target.value)} className={fieldClass}>
          {editable.map((playlist) => (
            <option key={playlist.uri} value={playlist.uri}>
              {playlist.Name}
            </option>
          ))}
          <option value="">{t.playlist.createNew}</option>
        </select>
      </label>
      {selected === '' && (
        <label className="mt-4 block text-sm">
          {t.playlist.newName}
          <input name="name" required pattern=".*\S.*" autoComplete="off" className={fieldClass} />
        </label>
      )}
    </Dialog>
  );
}
