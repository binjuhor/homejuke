import { useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { call } from '../../api/client';
import { refreshAll } from '../../api/live-updates';
import type { CurrentSong } from '../../api/types';
import { Dialog, fieldClass } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { isFromLink, songTitle } from '../../lib/song-text';

const text = t.song.name;

/** Files and songs from links can get another name. Radio stations have a form of their own. */
export function useCanEditName(uri: string | undefined): boolean {
  const isAdmin = useIsAdmin();
  return isAdmin && Boolean(uri) && (!uri!.includes('://') || isFromLink(uri!));
}

export function EditName({ song, onClose }: { song: CurrentSong; onClose: () => void }) {
  const client = useQueryClient();
  const uri = song.uri!;
  const fromLink = isFromLink(uri);
  async function save(form: FormData): Promise<void> {
    const field = (name: string) => String(form.get(name)).trim();
    await call('SONG_RENAME', { uri, title: field('title'), artist: field('artist') });
    showToast(text.saved);
    // Without live updates, nothing else would show the new name.
    void refreshAll(client);
  }
  return (
    <Dialog title={text.edit} confirmLabel={text.save} onConfirm={save} onClose={onClose}>
      <label className="text-sm">
        {text.title}
        <input name="title" defaultValue={songTitle(song)} required={!fromLink} maxLength={500} className={fieldClass} />
      </label>
      <label className="text-sm">
        {text.artist}
        <input name="artist" defaultValue={song.Artist?.join(', ')} maxLength={500} className={fieldClass} />
      </label>
      <p className="text-sm text-muted">{fromLink ? text.linkHint : text.fileHint}</p>
    </Dialog>
  );
}

export function EditNameButton({ song, className = 'text-muted' }: { song: CurrentSong; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!useCanEditName(song.uri)) return null;
  return (
    <>
      <IconButton
        icon={Pencil}
        size={18}
        label={text.editOf(songTitle(song))}
        onClick={() => setOpen(true)}
        className={className}
      />
      {open && <EditName song={song} onClose={() => setOpen(false)} />}
    </>
  );
}
