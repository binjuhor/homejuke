import { type LucideIcon, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { t } from '../i18n';
import { IconButton } from './icon-button';

export interface SheetAction {
  icon: LucideIcon;
  label: string;
  run: () => void;
}

/** A list of actions at the bottom of the screen, for phones. Render it only while it is open. */
export function ActionSheet({ title, actions, onClose }: { title: string; actions: SheetAction[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      // The backdrop belongs to the dialog itself, while everything inside is a child.
      onClick={(event) => event.target === ref.current && ref.current?.close()}
      className="mt-auto mb-0 w-full max-w-none rounded-t-2xl border-t border-line bg-raised text-ink backdrop:bg-black/50"
    >
      <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mb-1 flex items-center justify-between gap-2 pl-3">
          <h2 className="truncate font-semibold">{title}</h2>
          <IconButton icon={X} label={t.common.dismiss} onClick={() => ref.current?.close()} />
        </div>
        <ul>
          {actions.map(({ icon: Icon, label, run }) => (
            <li key={label}>
              <button
                type="button"
                onClick={() => {
                  ref.current?.close();
                  run();
                }}
                className="flex min-h-12 w-full items-center gap-4 rounded-lg px-3 text-left text-sm hover:bg-surface"
              >
                <Icon size={20} className="shrink-0 text-muted" aria-hidden /> {label}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
