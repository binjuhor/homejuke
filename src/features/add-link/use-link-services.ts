import { useQuery } from '@tanstack/react-query';
import { scriptsQuery } from '../scripts/scripts-query';
import type { Provider } from './parse-link';

const SCRIPTS: Record<Provider, string> = { nct: 'PlayNCT', youtube: 'PlayYouTube' };

/** Services that links work for here. Each one is optional and needs its script. */
export function useLinkServices(): Provider[] {
  const { data: scripts } = useQuery(scriptsQuery);
  const providers = Object.keys(SCRIPTS) as Provider[];
  // Until the list is there, assume the usual case, so the page doesn't jump.
  return scripts ? providers.filter((provider) => scripts.some(({ name }) => name === SCRIPTS[provider])) : providers;
}
