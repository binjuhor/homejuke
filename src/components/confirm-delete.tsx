import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { t } from '../i18n';
import { Dialog } from './dialog';
import { IconButton } from './icon-button';

interface Props {
  label: string;
  question: string;
  detail: string;
  onDelete: () => Promise<unknown>;
}

/** Delete button that asks first. */
export function ConfirmDelete({ label, question, detail, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon={Trash2} size={18} label={label} onClick={() => setOpen(true)} />
      {open && (
        <Dialog title={question} confirmLabel={t.common.delete} onClose={() => setOpen(false)} onConfirm={onDelete}>
          <p className="text-sm text-muted">{detail}</p>
        </Dialog>
      )}
    </>
  );
}
