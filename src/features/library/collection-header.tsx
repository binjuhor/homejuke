import { useMutation } from '@tanstack/react-query';
import { ListPlus, Play } from 'lucide-react';
import type { ReactNode } from 'react';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';

interface Props {
  title: string;
  subtitle?: string;
  cover?: ReactNode;
  /** Adds the whole collection to the queue, after what is already there. */
  add?: (play: boolean) => Promise<unknown>;
  children?: ReactNode;
}

export function CollectionHeader({ title, subtitle, cover, add, children }: Props) {
  const adding = useMutation({
    mutationFn: async (play: boolean) => add?.(play),
    onSuccess: (_result, play) => {
      if (!play) showToast(t.collection.queued);
    },
  });
  const buttonClass = 'flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold disabled:opacity-50';
  return (
    <header className="mb-6 flex flex-wrap items-end gap-5 px-2">
      {cover}
      <div className="min-w-0">
        <h1 className="text-2xl font-bold break-words sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {add && (
            <>
              <button
                type="button"
                disabled={adding.isPending}
                onClick={() => adding.mutate(true)}
                className={`${buttonClass} bg-accent text-on-accent`}
              >
                <Play size={16} fill="currentColor" aria-hidden /> {t.collection.play}
              </button>
              <button
                type="button"
                disabled={adding.isPending}
                onClick={() => adding.mutate(false)}
                className={`${buttonClass} border border-line`}
              >
                <ListPlus size={18} aria-hidden /> {t.collection.queue}
              </button>
            </>
          )}
          {children}
        </div>
      </div>
    </header>
  );
}
