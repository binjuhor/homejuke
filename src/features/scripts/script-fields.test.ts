import { expect, it } from 'vitest';
import { actionOf } from '../home/home-icons';
import { collectAnswers, parseArgument, parseDialogField } from './script-fields';

it('reads every kind of script input', () => {
  expect(parseArgument('NctLink')).toEqual({ type: 'text', name: 'NctLink', value: '' });
  expect(parseArgument('Pin|password')).toEqual({ type: 'password', name: 'Pin', value: '' });
  expect(parseArgument('Loud|checkbox')).toEqual({ type: 'checkbox', name: 'Loud', checked: false });
  expect(parseArgument('Room|select;Bath;Hall')).toMatchObject({
    type: 'select',
    choices: [
      { value: 'Bath', label: 'Bath' },
      { value: 'Hall', label: 'Hall' },
    ],
  });
  expect(parseArgument('Odd|unknown').type).toBe('text');
});

it('reads questions from a running script', () => {
  expect(
    parseDialogField({ name: 'Song', type: 'list', value: ['a'], displayValue: [{ title: 'A', text: 'x', small: 'y' }] }),
  ).toMatchObject({ choices: [{ value: 'a', label: 'A', detail: 'x · y' }] });
  expect(parseDialogField({ name: 'None', type: 'select', value: {} })).toMatchObject({ choices: [], value: '' });
  expect(parseDialogField({ name: 'On', type: 'checkbox', value: 'true' })).toMatchObject({ checked: true });
});

it('collects answers as strings', () => {
  const form = new FormData();
  form.append('Days', 'Mon');
  form.append('Days', 'Wed');
  form.append('Name', 'x');
  const fields = ['Name', 'Days|list;Mon;Tue;Wed', 'Loud|checkbox', 'Speed|radio;slow;fast'].map(parseArgument);
  expect(collectAnswers(fields, form)).toEqual({ Name: 'x', Days: 'Mon;;Wed', Loud: 'false' });
});

const icon = (cmd: string, ...options: string[]) => ({ type: 'icon', name: 'x', cmd, options });

it('understands shortcuts made in classic myMPD', () => {
  expect(actionOf(icon('execScriptFromOptions', 'PlayNCT', 'NctLink'))).toEqual({
    kind: 'script',
    script: 'PlayNCT',
    arguments: ['NctLink'],
  });
  expect(actionOf(icon('execScriptFromOptions', 'Plain', ''))).toMatchObject({ arguments: [] });
  expect(actionOf(icon('replaceQueue', 'plist', 'Boots')).kind).toBe('queue');
  expect(actionOf(icon('appGoto', 'Browse')).kind).toBe('classic');
  expect(actionOf(icon('constructor', 'plist', 'x')).kind).toBe('classic');
});

it('never links to anything but web pages', () => {
  expect(actionOf(icon('openExternalLink', 'https://example.com', 'true')).kind).toBe('link');
  expect(actionOf(icon('openExternalLink', 'javascript:alert(1)')).kind).toBe('classic');
});
