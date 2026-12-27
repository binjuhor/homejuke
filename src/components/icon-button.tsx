import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

interface Props extends Omit<ComponentProps<'button'>, 'children'> {
  icon: LucideIcon;
  label: string;
  size?: number;
  filled?: boolean;
}

/** Icon-only button with an accessible name, and larger on phones to suit fingers. */
export function IconButton({ icon: Icon, label, size = 20, filled = false, className = '', ...rest }: Props) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-10 max-md:size-11 shrink-0 place-items-center rounded-full transition-colors hover:text-accent disabled:opacity-40 disabled:hover:text-current ${className}`}
      {...rest}
    >
      <Icon size={size} fill={filled ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}
