import { Heart, ListMusic } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '../../components/icon-button';
import { t } from '../../i18n';
import { AddToPlaylist } from '../playlists/add-to-playlist';
import { useFavourite } from './use-favourites';

interface Props {
  uri: string;
  title: string;
  className?: string;
}

export function FavouriteButton({ uri, title, className = '' }: Props) {
  const { isFavourite, ready, toggle } = useFavourite(uri);
  return (
    <IconButton
      icon={Heart}
      size={18}
      filled={isFavourite}
      disabled={!ready}
      label={isFavourite ? t.song.removeFavourite(title) : t.song.addFavourite(title)}
      onClick={toggle}
      className={className || (isFavourite ? 'text-accent' : 'text-muted')}
    />
  );
}

export function PlaylistButton({ uri, title, className = 'text-muted' }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        icon={ListMusic}
        size={18}
        label={t.song.addToPlaylist(title)}
        onClick={() => setOpen(true)}
        className={className}
      />
      {open && <AddToPlaylist uri={uri} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}
