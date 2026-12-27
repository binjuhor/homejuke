import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, useState } from 'react';
import { playlistsQuery } from '../../api/library-queries';
import { serverInfoQuery } from '../../api/queries';
import type { Timer } from '../../api/types';
import { Dialog, fieldClass } from '../../components/dialog';
import { t } from '../../i18n';
import { useScriptAnswers, useScriptNames } from '../scripts/script-choice';
import { DAY, MAX_INTERVAL, repeatOf, type Repeat, splitInterval, startTime, UNITS } from './timer';

const NEW: Timer = {
  timerid: 0,
  name: '',
  enabled: true,
  interval: DAY,
  startHour: 7,
  startMinute: 0,
  weekdays: Array<boolean>(7).fill(true),
  action: 'player',
  subaction: 'startplay',
  volume: 50,
  playlist: '',
  preset: '',
  arguments: {},
};
const REPEATS: Repeat[] = ['daily', 'custom', 'once', 'delete'];
const SCRIPT = 'script ';

interface Props {
  timer: Timer | null;
  onSave: (timer: Timer) => Promise<unknown>;
  onClose: () => void;
}

export function TimerForm({ timer, onSave, onClose }: Props) {
  const original = timer ?? NEW;
  const originalScript = original.action === 'script' ? original.subaction : '';
  const [repeat, setRepeat] = useState(repeatOf(original.interval));
  const [action, setAction] = useState(originalScript ? SCRIPT + originalScript : original.subaction);
  const [days, setDays] = useState(original.weekdays);
  const [volume, setVolume] = useState(original.volume);
  const script = action.startsWith(SCRIPT) ? action.slice(SCRIPT.length) : '';
  const scripts = useScriptNames(originalScript);
  const { inputs, answersFrom } = useScriptAnswers(script, { script: originalScript, arguments: original.arguments });
  const playlists = useQuery(playlistsQuery).data?.map(({ uri }) => uri) ?? [];
  const presets = useQuery(serverInfoQuery).data?.presets ?? [];
  const withSaved = (names: string[], saved: string) => (saved && !names.includes(saved) ? [saved, ...names] : names);
  const { count, unit } = splitInterval(original.interval > 0 ? original.interval : DAY);
  const repeats = repeat === 'daily' || repeat === 'custom';
  const plays = action === 'startplay';

  function save(form: FormData): Promise<unknown> {
    const [hour, minute] = String(form.get('time')).split(':').map(Number);
    const interval = {
      daily: DAY,
      once: 0,
      delete: -1,
      custom: Number(form.get('count')) * Number(form.get('unit')),
    }[repeat];
    if (interval > MAX_INTERVAL) return Promise.reject(new Error(t.timers.tooLong));
    if (repeats && !days.some(Boolean)) return Promise.reject(new Error(t.timers.noDays));
    return onSave({
      timerid: original.timerid,
      enabled: original.enabled,
      name: String(form.get('name')).trim(),
      startHour: hour!,
      startMinute: minute!,
      interval,
      // A timer that runs once does so within a day. On an unticked day myMPD would skip that only chance.
      weekdays: repeats ? days : NEW.weekdays,
      action: script ? 'script' : 'player',
      subaction: script || action,
      volume,
      playlist: plays ? String(form.get('playlist')) : original.playlist,
      preset: plays ? String(form.get('preset') ?? original.preset) : original.preset,
      arguments: script ? answersFrom(form) : {},
    });
  }

  return (
    <Dialog
      title={timer ? t.timers.edit(timer.name) : t.timers.add}
      confirmLabel={t.common.save}
      onClose={onClose}
      onConfirm={save}
    >
      <label className="block text-sm">
        {t.common.name}
        <input
          name="name"
          required
          pattern=".*\S.*"
          maxLength={200}
          autoComplete="off"
          defaultValue={original.name}
          className={fieldClass}
        />
      </label>
      <label className="block text-sm">
        {t.timers.time}
        <input type="time" name="time" required defaultValue={startTime(original)} className={fieldClass} />
      </label>
      <label className="block text-sm">
        {t.timers.repeat}
        <select value={repeat} onChange={(event) => setRepeat(event.target.value as Repeat)} className={fieldClass}>
          {REPEATS.map((value) => (
            <option key={value} value={value}>
              {t.timers.repeats[value]}
            </option>
          ))}
        </select>
      </label>
      {repeat === 'custom' && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">
            {t.timers.every}
            <input type="number" name="count" required min={1} defaultValue={count} className={fieldClass} />
          </label>
          <label className="block text-sm">
            {t.timers.unit}
            <select name="unit" defaultValue={unit.seconds} className={fieldClass}>
              {UNITS.map(({ seconds, name }) => (
                <option key={name} value={seconds}>
                  {t.timers.units[name]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {repeats && (
        <fieldset className="text-sm">
          <legend className="mb-1">{t.timers.onDays}</legend>
          <div className="flex flex-wrap gap-x-4">
            {t.timers.days.map((day, index) => (
              <label key={day} className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  checked={days[index] ?? false}
                  onChange={(event) => setDays(days.with(index, event.target.checked))}
                  className="size-5 accent-accent"
                />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="block text-sm">
        {t.timers.action}
        <select value={action} onChange={(event) => setAction(event.target.value)} className={fieldClass}>
          <option value="startplay">{t.timers.start}</option>
          <option value="stopplay">{t.timers.stop}</option>
          <optgroup label={t.scripts.title}>
            {scripts.map((name) => (
              <option key={name} value={SCRIPT + name}>
                {name}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {plays && (
        <>
          <label className="block text-sm">
            {t.playlist.choose}
            {/* Options can load after the form opens, so select the saved one again then. */}
            <select key={playlists.length} name="playlist" defaultValue={original.playlist} className={fieldClass}>
              <option value="">{t.timers.currentQueue}</option>
              {withSaved(playlists, original.playlist).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            {t.player.volume}: {volume}%
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(event) => setVolume(event.target.valueAsNumber)}
              style={{ '--fill': `${volume}%` } as CSSProperties}
              className="slider mt-2 block w-full"
            />
          </label>
          {(presets.length > 0 || original.preset) && (
            <label className="block text-sm">
              {t.timers.preset}
              <select key={presets.length} name="preset" defaultValue={original.preset} className={fieldClass}>
                <option value="">{t.timers.noPreset}</option>
                {withSaved(presets, original.preset).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {script && inputs}
    </Dialog>
  );
}
