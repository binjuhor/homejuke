import { X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n';

type Kind = 'info' | 'error';
interface Toast {
  id: number;
  text: string;
  kind: Kind;
}

const MAX_VISIBLE = 3;
let toasts: Toast[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function update(next: Toast[]): void {
  toasts = next;
  listeners.forEach((listener) => listener());
}

function dismiss(id: number): void {
  update(toasts.filter((toast) => toast.id !== id));
}

export function showToast(text: string, kind: Kind = 'info'): void {
  const id = nextId++;
  // myMPD can report one problem twice, once with extra technical detail. Keep the shorter text.
  const same = toasts.find((toast) => toast.text.includes(text) || text.includes(toast.text));
  const shown = same && same.text.length < text.length ? same.text : text;
  update([...toasts.filter((toast) => toast !== same), { id, text: shown, kind }].slice(-MAX_VISIBLE));
  setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4000);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function Toasts() {
  const visible = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-4 bottom-36 z-40 md:bottom-24 flex flex-col items-center gap-2 md:items-end"
    >
      {visible.map(({ id, text, kind }) => (
        <div
          key={id}
          className={`pointer-events-auto flex max-w-md items-start gap-3 rounded-lg border bg-raised px-4 py-3 text-sm shadow-lg ${
            kind === 'error' ? 'border-accent' : 'border-line'
          }`}
        >
          <span className="max-h-32 min-w-0 overflow-auto break-words">{text}</span>
          <button type="button" aria-label={t.common.dismiss} onClick={() => dismiss(id)} className="text-muted">
            <X size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
