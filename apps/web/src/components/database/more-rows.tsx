'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseRow } from '@exocortex/contracts';
import { Button } from '@exocortex/ui';

import { type DatabaseRowsQuery } from '@/lib/api/database-queries';

/**
 * The end of a view that has not loaded every row yet (issue #447): it says so
 * and loads the next rows before the reader gets here.
 *
 * What reports "nearly here" is a strip as tall as the window, laid over the
 * rows above. It is watched against whatever scrolls, so it works in a view
 * with a scrollport of its own and in one embedded in a page. `sticky left-0`
 * keeps it in sight of a table scrolled sideways.
 */
export function MoreRows({ query }: { query: DatabaseRowsQuery }) {
  const t = useTranslations('database.rows');
  const stripRef = React.useRef<HTMLDivElement>(null);
  const [near, setNear] = React.useState(false);
  const { canLoadMore, loadMore } = query;

  React.useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) return undefined;
    const observer = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting ?? false));
    observer.observe(strip);
    return () => observer.disconnect();
  }, [query.hasMore]);

  // Asked again after every page: a short page can leave the strip in sight,
  // and the observer only reports a change.
  React.useEffect(() => {
    if (near && canLoadMore) loadMore();
  }, [canLoadMore, loadMore, near]);

  if (!query.hasMore) return null;
  return (
    <div className="sticky left-0 w-full" data-testid="more-rows">
      <div
        ref={stripRef}
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-screen"
      />
      <MoreRowsLine
        query={query}
        text={t(query.loadMoreFailed ? 'moreFailed' : 'more', { count: query.rows.length })}
      />
    </div>
  );
}

/**
 * The same for a board, which cannot wait to be scrolled: a column whose cards
 * come late would look empty. Its rows are all read at once
 * (`useAllDatabaseRows`), so this only speaks up while that is still going on,
 * when it failed, or at the most a board reads on its own.
 */
export function BoardMoreRows({ query }: { query: DatabaseRowsQuery }) {
  const t = useTranslations('database.rows');
  if (!query.hasMore) return null;
  return (
    <div className="px-3 pt-2" data-testid="more-rows">
      <MoreRowsLine
        query={query}
        text={t(query.loadMoreFailed ? 'boardMoreFailed' : 'boardMore', {
          count: query.rows.length,
        })}
      />
    </div>
  );
}

function MoreRowsLine({ query, text }: { query: DatabaseRowsQuery; text: string }) {
  const t = useTranslations('database.rows');
  return (
    <p className="relative flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-muted-foreground">
      <span role={query.loadMoreFailed ? 'alert' : undefined}>{text}</span>
      <Button
        variant="ghost"
        size="sm"
        disabled={query.isBusy}
        onClick={query.loadMore}
        data-testid="load-more-rows"
      >
        {t(query.loadMoreFailed ? 'retry' : 'loadMore')}
      </Button>
    </p>
  );
}

/**
 * The loaded rows, with a batch of new ones drawn in the background.
 *
 * The next page is up to five hundred rows, and drawing them in one go would
 * hold the page still while somebody scrolls. So while the list grows, the old
 * one stays until React has the longer one ready in between frames. Everything
 * else -- the first page, another view, an edit, a move -- is shown at once.
 */
export function useGrowingRows(loaded: DatabaseRow[]): DatabaseRow[] {
  const drawn = React.useDeferredValue(loaded);
  return onlyGrew(drawn, loaded) ? drawn : loaded;
}

/** Whether `next` is `drawn` untouched, with more rows behind it. */
export function onlyGrew(drawn: readonly DatabaseRow[], next: readonly DatabaseRow[]): boolean {
  return (
    drawn.length > 0 &&
    drawn.length < next.length &&
    drawn.every((row, index) => row === next[index])
  );
}
