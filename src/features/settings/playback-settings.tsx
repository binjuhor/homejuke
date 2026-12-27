import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useIsAdmin } from '../../api/account';
import { ApiError, call } from '../../api/client';
import { settingsQuery } from '../../api/queries';
import type { SettingValues } from '../../api/types';
import { ConfirmDelete } from '../../components/confirm-delete';
import { Dialog, fieldClass } from '../../components/dialog';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { AddButton } from '../scripts/add-button';
import type { SettingField } from './setting-fields';
import { SettingsForm } from './settings-form';

const text = t.settings.playback;
const FIELDS: SettingField[] = [
  {
    kind: 'select',
    name: 'consume',
    label: text.consume,
    hint: text.consumeHint,
    choices: [
      ['0', text.consumes.off],
      ['1', text.consumes.on],
      ['oneshot', text.consumes.once],
    ],
  },
  { kind: 'number', name: 'crossfade', label: text.crossfade, hint: text.crossfadeHint, min: 0, max: 100 },
  {
    kind: 'select',
    name: 'replaygain',
    label: text.replaygain,
    hint: text.replaygainHint,
    choices: [
      ['off', text.replaygains.off],
      ['auto', text.replaygains.auto],
      ['track', text.replaygains.track],
      ['album', text.replaygains.album],
    ],
  },
  { kind: 'number', name: 'mixrampDb', label: text.mixrampDb, min: -100, max: 0, decimal: true },
  { kind: 'number', name: 'mixrampDelay', label: text.mixrampDelay, hint: text.mixrampHint, min: -1, max: 100, decimal: true },
  { kind: 'switch', name: 'autoPlay', label: text.autoPlay, hint: text.autoPlayHint },
];

/** Everything a preset can hold. */
const PRESET_OPTIONS = [
  'random', 'repeat', 'single', 'consume', 'crossfade', 'replaygain', 'mixrampDb', 'mixrampDelay', 'autoPlay',
  'jukeboxMode', 'jukeboxPlaylist', 'jukeboxQueueLength', 'jukeboxUniqTag', 'jukeboxLastPlayed', 'jukeboxIgnoreHated',
  'jukeboxAutostart', 'jukeboxFilterInclude', 'jukeboxFilterExclude', 'jukeboxMinSongDuration', 'jukeboxMaxSongDuration',
];

function Presets({ names, onApplied }: { names: string[]; onApplied: () => void }) {
  const client = useQueryClient();
  const isAdmin = useIsAdmin();
  const [adding, setAdding] = useState(false);
  const refresh = () => {
    for (const key of ['settings', 'options', 'server-info', 'jukebox']) {
      void client.invalidateQueries({ queryKey: [key] });
    }
  };
  const apply = useMutation({
    mutationFn: (name: string) => call('PRESET_APPLY', { name }),
    onSuccess: async (_result, name) => {
      showToast(text.presetApplied(name));
      await client.fetchQuery(settingsQuery);
      onApplied();
    },
    onSettled: refresh,
  });
  const add = useMutation({
    meta: { shownInPlace: true },
    mutationFn: async (name: string) => {
      if (names.includes(name)) throw new ApiError(text.presetTaken(name));
      // Read again, since the player may have changed while this page was open.
      const now = await client.fetchQuery(settingsQuery);
      const options = PRESET_OPTIONS.flatMap((key) => (now[key] === undefined ? [] : [[key, now[key]]]));
      await call('PLAYER_OPTIONS_SET', { ...(Object.fromEntries(options) as SettingValues), name });
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    meta: { shownInPlace: true },
    mutationFn: (name: string) => call('PRESET_RM', { name }),
    onSettled: refresh,
  });
  if (!isAdmin && names.length === 0) return null;
  return (
    <section aria-label={text.presets} className="mb-6 rounded-xl border border-line p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{text.presets}</h2>
      <p className="mt-1 mb-4 text-sm text-muted">{text.presetsHint}</p>
      <ul className="mb-4">
        {names.map((name) => (
          <li key={name} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
            <button
              type="button"
              aria-label={text.applyPreset(name)}
              disabled={apply.isPending}
              onClick={() => apply.mutate(name)}
              className="h-10 rounded-full border border-line px-4 font-semibold disabled:opacity-50"
            >
              {text.apply}
            </button>
            {isAdmin && (
              <ConfirmDelete
                label={text.removePreset(name)}
                question={text.removePresetQuestion(name)}
                detail={t.common.cannotUndo}
                onDelete={() => remove.mutateAsync(name)}
              />
            )}
          </li>
        ))}
      </ul>
      {isAdmin && (
        <div className="-mx-2 -mb-4">
          <AddButton icon={Plus} onClick={() => setAdding(true)}>
            {text.addPreset}
          </AddButton>
        </div>
      )}
      {adding && (
        <Dialog
          title={text.addPreset}
          confirmLabel={t.common.save}
          onClose={() => setAdding(false)}
          onConfirm={(form) => add.mutateAsync(String(form.get('name')).trim())}
        >
          <label className="block text-sm">
            {t.common.name}
            <input name="name" required pattern=".*\S.*" maxLength={200} autoComplete="off" className={fieldClass} />
          </label>
        </Dialog>
      )}
    </section>
  );
}

export function PlaybackSettings({ values }: { values: SettingValues & { presets?: string[] } }) {
  // Starts the form again with the values of the preset.
  const [applied, setApplied] = useState(0);
  return (
    <>
      <SettingsForm
        key={applied}
        title={text.title}
        fields={FIELDS}
        values={values}
        save={(changes) => call('PLAYER_OPTIONS_SET', changes)}
      />
      <Presets names={values.presets ?? []} onApplied={() => setApplied((count) => count + 1)} />
    </>
  );
}
