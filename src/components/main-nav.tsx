import { House, Library, Radio, Search, SquareTerminal } from 'lucide-react';
import { t } from '../i18n';
import { PageLink, pathTo } from '../lib/router';

const LINKS = [
  { page: 'home', href: '#/', icon: House },
  { page: 'search', href: pathTo('search'), icon: Search },
  { page: 'library', href: pathTo('library', 'playlists'), icon: Library },
  { page: 'radio', href: pathTo('radio'), icon: Radio },
  { page: 'scripts', href: pathTo('scripts'), icon: SquareTerminal },
] as const;

export type MainPage = (typeof LINKS)[number]['page'];

interface Props {
  current: MainPage | 'settings';
  /** At the top on large screens, within reach of the thumb on phones. */
  place: 'top' | 'bottom';
}

export function MainNav({ current, place }: Props) {
  const top = place === 'top';
  return (
    <nav aria-label={t.nav.label} className={top ? 'flex gap-1 max-md:hidden' : 'grid grid-cols-5 md:hidden'}>
      {LINKS.map(({ page, href, icon: Icon }) => (
        <PageLink
          key={page}
          href={href}
          aria-current={page === current ? 'page' : undefined}
          className={`flex items-center font-medium ${
            top ? 'h-10 gap-2 rounded-full px-3 text-sm' : 'h-14 flex-col justify-center gap-1 text-[0.6875rem]'
          } ${page === current ? `text-accent ${top ? 'bg-surface' : ''}` : 'text-muted hover:text-ink'}`}
        >
          <Icon size={top ? 18 : 22} aria-hidden />
          {t.nav[page]}
        </PageLink>
      ))}
    </nav>
  );
}
