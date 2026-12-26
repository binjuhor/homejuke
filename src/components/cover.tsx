import { useQuery } from '@tanstack/react-query';
import { Music } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

function coverUrl(uri: string, small: boolean): string {
  return `/${small ? 'albumart-thumb' : 'albumart'}?offset=0&uri=${encodeURIComponent(uri)}`;
}

/** myMPD redirects to its own placeholder when a song has no cover. We draw ours instead. */
async function hasCover(url: string): Promise<boolean> {
  const response = await fetch(url, { redirect: 'manual' });
  return response.ok;
}

export function songHue(uri: string): number {
  let hash = 0;
  for (const char of uri) hash = (hash * 31 + char.codePointAt(0)!) % 360;
  return hash;
}

export function hueStyle(uri: string): CSSProperties {
  return { '--hue': songHue(uri) } as CSSProperties;
}

interface Props {
  uri: string | undefined;
  small?: boolean;
  className?: string;
}

export function Cover({ uri, small = false, className = '' }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  // Reading covers is slow for myMPD, so skip rows nobody has scrolled to.
  useEffect(() => {
    if (seen) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setSeen(true);
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [seen]);
  const url = uri ? coverUrl(uri, small) : '';
  const { data: found } = useQuery({
    queryKey: ['cover', url],
    queryFn: () => hasCover(url),
    enabled: seen && url !== '',
    staleTime: 10 * 60_000,
  });
  return (
    <div
      ref={ref}
      style={hueStyle(uri ?? '')}
      className={`song-gradient grid shrink-0 place-items-center overflow-hidden text-white/70 ${className}`}
    >
      {url && found ? (
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        <Music className="size-2/5" aria-hidden />
      )}
    </div>
  );
}
