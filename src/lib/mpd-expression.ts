export type Tag = 'any' | 'filename' | 'Title' | 'Artist' | 'Album' | 'Genre';

/** Quotes text for an MPD filter. Without this, a quote or backslash breaks the search. */
function quote(text: string): string {
  return `'${text.replace(/[\\'"]/g, '\\$&')}'`;
}

export function contains(tag: Tag, text: string): string {
  return `((${tag} contains ${quote(text)}))`;
}

/** The parts of a filter made by contains(), or null for any other filter. */
export function parseContains(expression: string): { tag: string; text: string } | null {
  const [, tag, text] = /^\(\((\w+) contains '((?:\\.|[^'\\])*)'\)\)$/.exec(expression) ?? [];
  return tag && text !== undefined ? { tag, text: text.replace(/\\(.)/g, '$1') } : null;
}

export function equals(tag: Tag, text: string): string {
  return `((${tag} == ${quote(text)}))`;
}
