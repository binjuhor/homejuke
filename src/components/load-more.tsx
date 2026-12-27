import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { t } from '../i18n';

type Query = Pick<
  UseInfiniteQueryResult,
  'hasNextPage' | 'isFetching' | 'isFetchNextPageError' | 'fetchNextPage'
>;

/** Loads the next page shortly before the user scrolls to the end of the list above it. */
export function LoadMore({ query }: { query: Query }) {
  const { fetchNextPage } = query;
  // Loading a page cancels a refresh in progress, so wait for it. After a failure, wait for the user.
  const canLoad = query.hasNextPage && !query.isFetching && !query.isFetchNextPageError;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!canLoad || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage();
      },
      { rootMargin: '600px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [canLoad, fetchNextPage]);
  return (
    <>
      <div ref={end} />
      {query.isFetchNextPageError && (
        <p className="py-4 text-center text-sm">
          <button type="button" className="text-accent underline" onClick={() => void fetchNextPage()}>
            {t.collection.loadMore}
          </button>
        </p>
      )}
    </>
  );
}
