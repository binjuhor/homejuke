import { type ReactNode, useEffect, useRef } from 'react';
import { t } from '../i18n';

export const fieldClass = 'mt-1 block h-11 w-full rounded-lg border border-line bg-canvas px-3 text-base';

interface Props {
  title: string;
  confirmLabel: string;
  onConfirm: (form: FormData) => void;
  onClose: () => void;
  children: ReactNode;
}

/** Modal form. Render it only while it is open. */
export function Dialog({ title, confirmLabel, onConfirm, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-line bg-raised p-6 text-ink backdrop:bg-black/50"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm(new FormData(event.currentTarget));
          ref.current?.close();
        }}
      >
        <h2 className="mb-3 text-lg font-semibold break-words">{title}</h2>
        {children}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={() => ref.current?.close()} className="h-10 rounded-full px-4 text-sm">
            {t.common.cancel}
          </button>
          <button className="h-10 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent">
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
