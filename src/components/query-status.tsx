import type { UseQueryResult } from '@tanstack/react-query';
import { t } from '../i18n';

interface Props {
  query: Pick<UseQueryResult, 'isPending' | 'isError' | 'data' | 'error' | 'refetch' | 'isSuccess'>;
  isEmpty: boolean;
  emptyText?: string;
}

/** What to show instead of a list while it is loading, broken or empty. */
export function QueryStatus({ query, isEmpty, emptyText = t.collection.empty }: Props) {
  const className = 'px-4 py-12 text-center text-muted';
  if (query.isError && !query.data) {
    return (
      <p role="alert" className={className}>
        {t.collection.failed} {query.error?.message}{' '}
        <button type="button" className="text-accent underline" onClick={() => void query.refetch()}>
          {t.errors.retry}
        </button>
      </p>
    );
  }
  if (query.isPending) return <p className={className}>{t.collection.loading}</p>;
  return query.isSuccess && isEmpty ? <p className={className}>{emptyText}</p> : null;
}
