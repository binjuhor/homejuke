import { expect, test } from 'vitest';
import { changedValues, type SettingField } from './setting-fields';

const fields: SettingField[] = [
  { kind: 'switch', name: 'random', label: '' },
  { kind: 'number', name: 'crossfade', label: '', min: 0, max: 10 },
  { kind: 'text', name: 'host', label: '' },
  { kind: 'password', name: 'pass', label: '' },
];
const start = { random: true, crossfade: 0, host: 'mpd', pass: 'dontsetpassword', other: 'kept' };

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

test('sends nothing when nothing was changed', () => {
  expect(changedValues(fields, form({ random: 'on', crossfade: '0', host: 'mpd', pass: '' }), start)).toEqual({});
});

test('sends only what was changed, with its own type', () => {
  expect(changedValues(fields, form({ crossfade: '5', host: ' other ', pass: 'new' }), start)).toEqual({
    random: false,
    crossfade: 5,
    host: 'other',
    pass: 'new',
  });
});

test('removes a password only when asked to', () => {
  const values = { random: 'on', crossfade: '0', host: 'mpd', pass: '' };
  expect(changedValues(fields, form({ ...values, 'pass-remove': 'on' }), start)).toEqual({ pass: '' });
});

test('treats settings the server doesn’t report as empty', () => {
  expect(changedValues(fields, form({ crossfade: '0', host: '', pass: '' }), { crossfade: 0 })).toEqual({});
});
