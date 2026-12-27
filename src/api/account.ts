import { queryOptions, useQuery } from '@tanstack/react-query';
import { t } from '../i18n';
import { ApiError, goToLogin } from './client';

interface Account {
  name: string;
  role: 'admin' | 'user';
}

export const accountQuery = queryOptions({
  queryKey: ['account'],
  queryFn: async (): Promise<Account> => {
    const response = await fetch('/me').catch(() => null);
    if (response?.status === 401) goToLogin();
    if (!response?.ok) throw new ApiError(t.errors.unreachable);
    return (await response.json()) as Account;
  },
  staleTime: 60_000,
});

/** Only decides what to show. The gateway refuses what a person may not do. */
export function useIsAdmin(): boolean {
  return useQuery(accountQuery).data?.role === 'admin';
}
