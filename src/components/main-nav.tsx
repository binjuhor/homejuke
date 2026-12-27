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

export function MainNav({ current }: { current: MainPage | 'settings' }) {
  return (
    <nav aria-label={t.nav.label} className="flex gap-1">
      {LINKS.map(({ page, href, icon: Icon }) => (
        <PageLink
          key={page}
          href={href}
          aria-current={page === current ? 'page' : undefined}
          className={`flex h-10 items-center gap-2 rounded-full px-2.5 text-sm sm:px-3 font-medium ${
            page === current ? 'bg-surface text-accent' : 'text-muted hover:text-ink'
          }`}
        >
          <Icon size={18} aria-hidden />
          <span className="max-sm:sr-only">{t.nav[page]}</span>
        </PageLink>
      ))}
    </nav>
  );
}
