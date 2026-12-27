import type { Page } from './types';

export const PAGE_SIZE = 100;

/** A full page means there may be another. myMPD doesn't always know the total. */
export function nextOffset(page: Page<unknown>): number | undefined {
  return page.returnedEntities >= PAGE_SIZE ? page.offset + page.returnedEntities : undefined;
}

/** Loads every page, for lists that are needed whole. */
export async function loadAll<T>(load: (offset: number) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const page: Page<T> = await load(offset);
    items.push(...page.data);
    offset = nextOffset(page);
  }
  return items;
}
