import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { PageLink } from '../../lib/router';

const className = 'mx-2 mb-4 inline-flex h-10 items-center gap-2 rounded-full border border-line px-4 text-sm font-semibold';

interface Props {
  icon: LucideIcon;
  children: ReactNode;
  /** Opens a page instead of calling onClick. */
  href?: string;
  onClick?: () => void;
}

export function AddButton({ icon: Icon, children, href, onClick }: Props) {
  const content = (
    <>
      <Icon size={16} aria-hidden /> {children}
    </>
  );
  return href ? (
    <PageLink href={href} className={className}>
      {content}
    </PageLink>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  );
}
