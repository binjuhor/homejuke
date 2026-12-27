import { useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { uploadSong } from '../../api/upload';
import { Dialog } from '../../components/dialog';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';

const text = t.upload;
const ACCEPT = 'audio/*,.mp3,.flac,.m4a,.aac,.ogg,.opus,.wav,.aiff,.aif';

interface Item {
  file: File;
  /** From 0 to 1. Undefined before its turn. */
  sent?: number;
  done?: boolean;
  problem?: string;
}

function stateOf({ sent, done, problem }: Item): string {
  if (problem) return problem;
  if (done) return text.done;
  if (sent === undefined) return '';
  return sent < 1 ? text.progress(Math.floor(sent * 100)) : text.saving;
}

function UploadDialog({ folder, onClose }: { folder: string; onClose: () => void }) {
  const client = useQueryClient();
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const closed = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    closed.current = controller;
    return () => controller.abort();
  }, []);

  /** One after the other, so a slow connection finishes some songs instead of none. */
  async function upload(): Promise<void> {
    const { signal } = closed.current!;
    const change = (file: File, next: Omit<Item, 'file'>) =>
      setItems((all) => all.map((item) => (item.file === file ? { file, ...next } : item)));
    let failed = 0;
    setBusy(true);
    // After a problem, "Upload" tries only the rest again.
    for (const { file } of items.filter((item) => !item.done)) {
      try {
        change(file, { sent: 0 });
        await uploadSong(file, folder, (sent) => change(file, { sent }), signal);
        change(file, { done: true });
      } catch (error) {
        if (signal.aborted) return;
        failed += 1;
        change(file, { problem: error instanceof Error ? error.message : String(error) });
      }
    }
    setBusy(false);
    // Without live updates, nothing else would show the new songs.
    void client.invalidateQueries({ queryKey: ['library'] });
    if (failed > 0) throw new Error(text.failed(failed));
    showToast(text.added(items.length));
  }

  return (
    <Dialog title={text.title} confirmLabel={text.start} onConfirm={upload} onClose={onClose}>
      <label className="text-sm">
        {text.choose}
        <input
          type="file"
          multiple
          required
          accept={ACCEPT}
          disabled={busy}
          onChange={(event) => setItems([...(event.target.files ?? [])].map((file) => ({ file })))}
          className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-canvas p-1.5 text-sm file:mr-3 file:h-8 file:rounded-full file:border-0 file:bg-surface file:px-3 file:font-semibold file:text-ink disabled:opacity-50"
        />
      </label>
      <p className="text-sm text-muted">
        {text.hint} {folder && text.into(folder)}
      </p>
      {items.length > 0 && (
        <ul className="flex flex-col gap-2 text-sm">
          {items.map((item, index) => (
            <li key={index}>
              <span className="block break-words">{item.file.name}</span>
              <span className={`block break-words ${item.problem ? 'text-accent' : 'text-muted'}`}>{stateOf(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** Adds songs to a folder of the library. An empty name stands for the music folder itself. */
export function UploadButton({ folder }: { folder: string }) {
  const isAdmin = useIsAdmin();
  const [open, setOpen] = useState(false);
  if (!isAdmin) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 items-center gap-2 rounded-full border border-line px-4 text-sm font-semibold"
      >
        <Upload size={16} aria-hidden /> {text.title}
      </button>
      {open && <UploadDialog folder={folder} onClose={() => setOpen(false)} />}
    </>
  );
}
