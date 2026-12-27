import type { ReactNode } from 'react';
import { PageLink, pathTo } from '../../lib/router';

// Widgets are HTML from scripts, which may contain text from anywhere, such as song titles.
// Nothing of it reaches the page as HTML: known elements are rebuilt, and everything else is left out.

const TAGS = new Set([
  'p', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'small', 'sub', 'sup', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
]);
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr']);
/** Left out together with everything inside. */
const DROPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'title', 'textarea', 'select']);

/** Widgets are written for classic myMPD, which uses Bootstrap's class names. */
const CLASSES: Record<string, string> = {
  'text-center': 'text-center',
  'text-end': 'text-right',
  'text-truncate': 'truncate',
  'text-muted': 'text-muted',
  'text-secondary': 'text-muted',
  'text-success': 'text-accent',
  'fw-bold': 'font-bold',
  'd-flex': 'flex',
  'd-none': 'hidden',
  'align-items-center': 'items-center',
  'justify-content-between': 'justify-between',
  'list-group-item': 'border-b border-line px-3 py-2',
  'p-2': 'p-2',
  'p-3': 'p-3',
  'px-3': 'px-3',
  'me-2': 'mr-2',
};

function classesOf(element: Element): string | undefined {
  const known = [...element.classList].flatMap((name) => (Object.hasOwn(CLASSES, name) ? [CLASSES[name]] : []));
  return known.join(' ') || undefined;
}

/**
 * Only pictures of music. Any other address on this server could do something
 * just by being loaded: log out, or run a script.
 */
export function pictureUrl(source: string | null): string | null {
  if (!source) return null;
  if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(source)) return source;
  try {
    // Widgets use addresses relative to classic myMPD, at the top of this site.
    const url = new URL(source, `${window.location.origin}/`);
    const allowed = /^\/(albumart|albumart-thumb|playlistart|tagart|folderart|assets)(\/|$)/.test(url.pathname);
    // Encoded dots and slashes could still lead elsewhere once the server decodes them.
    const hidden = /%(2e|2f|5c|25)/i.test(url.pathname);
    return url.origin === window.location.origin && allowed && !hidden ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}

/** Finds the page for a click action of classic myMPD, if there is one here. */
export function pageForAction(json: string | null): string | null {
  if (!json) return null;
  try {
    const { cmd, options } = JSON.parse(json) as { cmd?: unknown; options?: unknown };
    if (!Array.isArray(options) || !options.every((option) => typeof option === 'string' && option)) return null;
    const [first, second] = options as string[];
    if (cmd === 'gotoAlbum' && first) return pathTo('album', first);
    if (cmd === 'gotoPlaylist' && first) return pathTo('playlist', first);
    if (cmd === 'gotoAlbumList' && (first === 'Artist' || first === 'Genre') && second) {
      return pathTo('tag', first, second);
    }
  } catch {
    // Not every script writes valid JSON.
  }
  return null;
}

function rebuildChildren(parent: Node): ReactNode[] {
  return [...parent.childNodes].map((node, index) => rebuild(node, index));
}

function rebuildElement(element: Element, key: number): ReactNode {
  const tag = element.localName;
  if (DROPPED.has(tag)) return null;
  if (tag === 'br' || tag === 'hr') return tag === 'br' ? <br key={key} /> : <hr key={key} className="border-line" />;
  // "image" is how pictures are written inside SVG.
  if (tag === 'img' || tag === 'image') {
    const source = pictureUrl(element.getAttribute('src') ?? element.getAttribute('href'));
    return (
      source && (
        <img
          key={key}
          src={source}
          alt={element.getAttribute('alt') ?? ''}
          className={tag === 'image' ? 'size-8 rounded object-cover' : 'max-w-full'}
        />
      )
    );
  }
  const className = classesOf(element);
  const children = rebuildChildren(element);
  if (tag === 'a') {
    const href = element.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) {
      return (
        <a key={key} href={href} target="_blank" rel="noreferrer" className={`text-accent underline ${className ?? ''}`}>
          {children}
        </a>
      );
    }
    return (
      <span key={key} className={className}>
        {children}
      </span>
    );
  }
  // The outline of the page shouldn't depend on scripts.
  if (/^h[1-6]$/.test(tag)) {
    return (
      <p key={key} className={`font-semibold ${className ?? ''}`}>
        {children}
      </p>
    );
  }
  if (!TAGS.has(tag)) return <span key={key}>{children}</span>;
  const Tag = tag as 'div';
  return (
    <Tag key={key} className={className}>
      {children}
    </Tag>
  );
}

function rebuild(node: Node, key: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    return TABLE_PARTS.has((node.parentNode as Element).localName) && !text.trim() ? null : text;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const element = node as Element;
  const content = rebuildElement(element, key);
  // A link can't hold another link, and can't go around part of a table.
  const inTable = TABLE_PARTS.has((element.parentNode as Element).localName);
  const nested = element.localName === 'a' ? false : element.querySelector('a, [data-href]') !== null;
  const page = nested || inTable ? null : pageForAction(element.getAttribute('data-href'));
  return page && !element.parentElement?.closest('a') ? (
    <PageLink key={key} href={page} className="block hover:bg-surface">
      {content}
    </PageLink>
  ) : (
    content
  );
}

/** Shows the HTML a widget script returned, without anything that could run code. */
export function WidgetContent({ html }: { html: string }) {
  // Parsing alone neither runs scripts nor loads pictures.
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return <div className="widget text-sm">{rebuildChildren(body)}</div>;
}
