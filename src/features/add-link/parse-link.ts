import type { Messages } from '../../i18n/en';

export type Provider = 'nct' | 'youtube';
export type LinkProblem = keyof Messages['addLink']['problems'];
export type ParsedLink = { provider: Provider; url: string } | { problem: LinkProblem };

const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
const NCT_HOST = /(^|\.)(nhaccuatui\.com|nct\.vn)$/;
const NCT_MUSIC = /\/(song|bai-hat|playlist|me\/create)\/./;

function youtubeId(url: URL): string | undefined {
  const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'youtu.be') return first;
  if (first === 'watch') return url.searchParams.get('v') ?? undefined;
  return ['shorts', 'live', 'embed'].includes(first) ? second : undefined;
}

/** Gives quick feedback only. The scripts check links again, because anyone can call them directly. */
export function parseLink(text: string): ParsedLink {
  const trimmed = text.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { problem: 'notLink' };
  }
  if (/\s/.test(trimmed) || !url.hostname.includes('.')) return { problem: 'notLink' };
  if (url.hostname === 'youtu.be' || YOUTUBE_HOSTS.includes(url.hostname)) {
    const id = youtubeId(url);
    return id && /^[\w-]{11}$/.test(id)
      ? { provider: 'youtube', url: `https://www.youtube.com/watch?v=${id}` }
      : { problem: 'notVideo' };
  }
  if (NCT_HOST.test(url.hostname)) {
    return NCT_MUSIC.test(url.pathname) ? { provider: 'nct', url: url.href } : { problem: 'notNctMusic' };
  }
  return { problem: 'unsupported' };
}
