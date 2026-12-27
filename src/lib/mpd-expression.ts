type Tag = 'any' | 'filename' | 'Title' | 'Artist' | 'Genre';

/** Quotes text for an MPD filter. Without this, a quote or backslash breaks the search. */
function quote(text: string): string {
  return `'${text.replace(/[\\'"]/g, '\\$&')}'`;
}

export function contains(tag: Tag, text: string): string {
  return `((${tag} contains ${quote(text)}))`;
}

export function equals(tag: Tag, text: string): string {
  return `((${tag} == ${quote(text)}))`;
}
