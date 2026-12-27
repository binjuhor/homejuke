import { type ReactNode, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

export const fieldClass = 'mt-1 block h-11 w-full rounded-lg border border-line bg-canvas px-3 text-base';

interface Props {
  title: string;
  confirmLabel: string;
  /** The dialog stays open until a returned promise succeeds, and shows why it failed. */
  onConfirm: (form: FormData) => void | Promise<unknown>;
  onClose: () => void;
  children: ReactNode;
}

/** Modal form. Render it only while it is open. */
export function Dialog({ title, confirmLabel, onConfirm, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => ref.current?.showModal(), []);
  async function confirm(form: FormData): Promise<void> {
    setBusy(true);
    setProblem('');
    try {
      await onConfirm(form);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return;
    } finally {
      setBusy(false);
    }
    ref.current?.close();
  }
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
          if (!busy) void confirm(new FormData(event.currentTarget));
        }}
      >
        <h2 className="mb-3 text-lg font-semibold break-words">{title}</h2>
        <div className="-mx-1 flex max-h-[60dvh] flex-col gap-4 overflow-y-auto px-1 pb-1">{children}</div>
        {problem && (
          <p role="alert" className="mt-4 text-sm break-words text-accent">
            {problem}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={() => ref.current?.close()} className="h-10 rounded-full px-4 text-sm">
            {t.common.cancel}
          </button>
          <button
            // A disabled button would lose the keyboard focus.
            aria-disabled={busy}
            className="h-10 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent aria-disabled:opacity-50"
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
