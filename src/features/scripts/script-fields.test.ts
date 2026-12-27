import { expect, it } from 'vitest';
import { actionOf } from '../home/home-icons';
import { collectAnswers, isChosen, parseArgument, parseDialogField, withAnswers } from './script-fields';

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

it('fills in saved answers', () => {
  const fields = ['Name', 'Loud|checkbox', 'Days|list;Mon;Tue;Wed', 'New'].map(parseArgument);
  const [name, loud, days, added] = withAnswers(fields, { Name: 'x', Loud: 'true', Days: 'Mon;;Wed', Old: 'y' });
  expect(name).toMatchObject({ value: 'x' });
  expect(loud).toMatchObject({ checked: true });
  expect(['Mon', 'Tue', 'Wed'].filter((day) => isChosen(days as { type: string; value: string }, day))).toEqual(['Mon', 'Wed']);
  expect(added).toEqual(parseArgument('New'));
});

it('keeps answers apart from other fields in the same form', () => {
  const form = new FormData();
  form.append('name', 'Timer');
  form.append('answer name', 'Answer');
  expect(collectAnswers([parseArgument('name')], form, 'answer ')).toEqual({ name: 'Answer' });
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
  expect(actionOf(icon('appGoto', 'Browse')).kind).toBe('unknown');
  expect(actionOf(icon('constructor', 'plist', 'x')).kind).toBe('unknown');
});

it('never links to anything but web pages', () => {
  expect(actionOf(icon('openExternalLink', 'https://example.com', 'true')).kind).toBe('link');
  expect(actionOf(icon('openExternalLink', 'javascript:alert(1)')).kind).toBe('unknown');
});

it('keeps a saved choice that the script no longer offers', () => {
  const [field] = withAnswers([parseArgument('Room|select;Kitchen;Bath')], { Room: 'Attic' });
  expect(field).toMatchObject({ value: 'Attic', choices: [{ value: 'Attic' }, { value: 'Kitchen' }, { value: 'Bath' }] });
});
