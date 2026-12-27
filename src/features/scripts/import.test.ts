import { expect, it } from 'vitest';
import { parseIndex, parseScript } from './import';

it('reads a published script', () => {
  const text = '-- {"name": "Hi", "file": "A/Hi.lua", "version": 3, "desc": "d", "order":0,"arguments":["a|select;b;c","d"]}\nlocal x = 1\n\nreturn x\n';
  expect(parseScript(text)).toEqual({
    draft: { name: 'Hi', order: 0, inputs: 'a|select;b;c\nd', content: 'local x = 1\n\nreturn x\n' },
    origin: { file: 'A/Hi.lua', version: 3 },
  });
});

it('refuses scripts without a usable description', () => {
  for (const text of ['', 'return 1\n', '-- {"name":"x"}\nreturn 1', '-- {broken\nreturn 1']) {
    expect(() => parseScript(text), text).toThrow('can’t be read');
  }
});

it('reads the list of published scripts', () => {
  expect(parseIndex('{"A/Hi.lua":{"name":"Hi","version":3}}')).toEqual([
    { file: 'A/Hi.lua', name: 'Hi', description: '', version: 3 },
  ]);
});
