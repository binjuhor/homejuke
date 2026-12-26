import { useMutation } from '@tanstack/react-query';
import { ListX, Save, Shuffle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { call } from '../../api/client';
import { Dialog } from '../../components/dialog';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';

export function QueueActions({ hasCurrent }: { hasCurrent: boolean }) {
  const [open, setOpen] = useState<'save' | 'clear' | null>(null);
  const shuffle = useMutation({ mutationFn: () => call('QUEUE_SHUFFLE') });
  const crop = useMutation({ mutationFn: () => call('QUEUE_CROP') });
  const clear = useMutation({ mutationFn: () => call('QUEUE_CLEAR') });
  const save = useMutation({
    mutationFn: (plist: string) => call('QUEUE_SAVE', { plist, mode: 'create' }),
    onSuccess: (_result, plist) => showToast(t.queue.saved(plist)),
  });
  return (
    <div className="flex text-muted">
      <IconButton icon={Save} label={t.queue.save} onClick={() => setOpen('save')} />
      <IconButton icon={Shuffle} label={t.queue.shuffle} onClick={() => shuffle.mutate()} />
      <IconButton icon={ListX} label={t.queue.crop} disabled={!hasCurrent} onClick={() => crop.mutate()} />
      <IconButton icon={Trash2} label={t.queue.clear} onClick={() => setOpen('clear')} />
      {open === 'save' && (
        <Dialog
          title={t.queue.save}
          confirmLabel={t.common.save}
          onClose={() => setOpen(null)}
          onConfirm={(form) => save.mutate(String(form.get('name')).trim())}
        >
          <label className="text-sm">
            {t.queue.playlistName}
            <input
              name="name"
              required
              pattern=".*\S.*"
              autoFocus
              autoComplete="off"
              className="mt-1 block h-11 w-full rounded-lg border border-line bg-canvas px-3 text-base"
            />
          </label>
        </Dialog>
      )}
      {open === 'clear' && (
        <Dialog
          title={t.queue.clearQuestion}
          confirmLabel={t.queue.clear}
          onClose={() => setOpen(null)}
          onConfirm={() => clear.mutate()}
        >
          <p className="text-sm text-muted">{t.queue.clearDetail}</p>
        </Dialog>
      )}
    </div>
  );
}
