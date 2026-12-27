import { Radio } from 'lucide-react';
import { useState } from 'react';
import { hueStyle } from '../../components/cover';

/** Pictures come through the server, which keeps a copy, so stations don't learn who is looking. */
export function imageUrl(image: string): string {
  if (/^https?:\/\//i.test(image)) return `/proxy-covercache?uri=${encodeURIComponent(image)}`;
  if (!image.startsWith('/')) return `/pics/thumbs/${encodeURIComponent(image)}`;
  // Anything else on this server could do more than show a picture, such as run a script.
  const { origin, pathname } = new URL(image, window.location.origin);
  return origin === window.location.origin && /^\/(pics|assets)\//.test(pathname) ? pathname : '';
}

export function StationImage({ image, name }: { image: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const url = image && imageUrl(image);
  return (
    <span
      style={hueStyle(name)}
      className="song-gradient grid size-12 shrink-0 place-items-center overflow-hidden rounded text-white/70"
    >
      {url && !failed ? (
        <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} className="size-full object-cover" />
      ) : (
        <Radio className="size-1/2" aria-hidden />
      )}
    </span>
  );
}
