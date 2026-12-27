import { setKeyboardOn, useKeyboardOn } from '../features/player/keyboard';
import { t } from '../i18n';
import { Dialog } from './dialog';

export function KeyboardHelp({ onClose }: { onClose: () => void }) {
  const on = useKeyboardOn();
  return (
    <Dialog title={t.keyboard.title} confirmLabel={t.common.save} onClose={onClose} onConfirm={(form) => setKeyboardOn(form.has('on'))}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        {t.keyboard.keys.map(([key, action]) => (
          <div key={key} className="contents">
            <dt>
              <kbd className="rounded border border-line bg-surface px-2 py-1 font-mono text-xs">{key}</kbd>
            </dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" role="switch" name="on" defaultChecked={on} className="size-5 accent-accent" />
        {t.keyboard.on}
      </label>
    </Dialog>
  );
}
