import { PageLink } from '../lib/router';

interface Props<T extends string> {
  label: string;
  tabs: readonly T[];
  current: T;
  names: Record<T, string>;
  hrefOf: (tab: T) => string;
}

/** Links between the parts of a page. */
export function PageTabs<T extends string>({ label, tabs, current, names, hrefOf }: Props<T>) {
  return (
    <nav aria-label={label} className="my-4 flex gap-2 overflow-x-auto px-2 py-1">
      {tabs.map((tab) => (
        <PageLink
          key={tab}
          href={hrefOf(tab)}
          aria-current={tab === current ? 'page' : undefined}
          className={`flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm md:min-h-9 ${
            tab === current ? 'bg-ink font-semibold text-canvas' : 'bg-surface'
          }`}
        >
          {names[tab]}
        </PageLink>
      ))}
    </nav>
  );
}
