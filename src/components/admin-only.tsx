import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { accountQuery } from '../api/account';
import { t } from '../i18n';
import { QueryStatus } from './query-status';

/** A page for admins. Others see why it isn't available. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const account = useQuery(accountQuery);
  if (!account.data) return <QueryStatus query={account} isEmpty={false} />;
  if (account.data.role !== 'admin') {
    return <p className="px-4 py-12 text-center text-muted">{t.errors.adminOnly}</p>;
  }
  return children;
}
