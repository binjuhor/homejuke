import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { pageForAction, pictureUrl, WidgetContent } from './widget-content';

afterEach(cleanup);
const show = (html: string) => render(<WidgetContent html={html} />).container;

it('leaves out everything that could run code', () => {
  const shown = show(`
    <script>alert(1)</script><style>* { display: none }</style><iframe src="https://example.com"></iframe>
    <img src="/x.png" onerror="alert(1)"><svg onload="alert(1)"><script>alert(1)</script></svg>
    <a href="javascript:alert(1)">a</a><a href=" javascript:alert(1)">b</a><a href="data:text/html,x">c</a>
    <form action="/logout"><button formaction="/logout">Go</button><input name="x"></form>
    <p onclick="alert(1)" style="position:fixed" id="root" class="fixed inset-0">Text</p>`);
  expect(shown.querySelector('script, style, iframe, img, svg, a, form, button, input')).toBeNull();
  for (const element of shown.querySelectorAll('.widget *')) {
    expect(element.getAttributeNames().filter((name) => name !== 'class')).toEqual([]);
  }
  expect(shown.querySelector('.fixed')).toBeNull();
  expect(shown.textContent).toContain('Text');
});

it('keeps text, tables and web links', () => {
  const shown = show(
    '<table class="table">\n<tr><th>Songs</th><td>12 &lt;b&gt;</td></tr></table><a href="https://example.com/a">Site</a>',
  );
  expect(shown.querySelector('td')?.textContent).toBe('12 <b>');
  expect(shown.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a');
  expect(shown.querySelector('a')?.getAttribute('rel')).toBe('noreferrer');
});

it('only loads pictures that have no side effects', () => {
  expect(pictureUrl('albumart-thumb/abc')).toBe('/albumart-thumb/abc');
  expect(pictureUrl('/albumart?offset=0&uri=a.mp3')).toBe('/albumart?offset=0&uri=a.mp3');
  for (const source of [
    '/logout',
    '/script/default/PlayNCT',
    '/albumart/../logout',
    '/albumart/%2e%2e/logout',
    '/albumart/..%2flogout',
    '/albumart/..%5clogout',
    '/albumart/%252e%252e/logout',
    '/albumartist',
    '//example.com/albumart/x',
    'https://example.com/albumart/x',
    'data:image/svg+xml;base64,AAAA',
    'http://[',
    '',
    null,
  ]) {
    expect(pictureUrl(source), String(source)).toBeNull();
  }
});

it('follows click actions that have a page here', () => {
  expect(pageForAction('{"cmd":"gotoAlbum","options":["a1"]}')).toBe('#/album/a1');
  expect(pageForAction('{"cmd":"gotoAlbumList","options":["Artist","A/B"]}')).toBe('#/tag/Artist/A%2FB');
  for (const action of ['{"cmd":"gotoAlbum","options":[a1]}', '{"cmd":"songDetails","options":["x"]}', 'null', '5', '']) {
    expect(pageForAction(action), action).toBeNull();
  }
  const shown = show(`<div data-href='{"cmd":"gotoPlaylist","options":["Mix"]}'>Mix<br><small>5 songs</small></div>`);
  expect(shown.querySelector('a')?.getAttribute('href')).toBe('#/playlist/Mix');
  expect(shown.querySelector('a')?.textContent).toBe('Mix5 songs');
});
