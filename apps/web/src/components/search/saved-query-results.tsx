'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type SavedQueryDisplay, type SavedQueryHit } from '@exocortex/contracts';
import { cn, EmptyState } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { documentHref } from '@/lib/document-href';
import { useFormatter } from '@/lib/formatter';

/**
 * The answer to a saved query, in the three layouts `SavedQueryDisplay` offers
 * (issue #74).
 *
 * One component for the search area, the smart view and the query block,
 * because the three differ in what surrounds the list and in nothing about the
 * list itself. A hit here is not a row of anything: it is a page somewhere in
 * the workspace, so every layout leads with the icon and the title and offers
 * the path, and none of them pretends to be a table of properties.
 */

export interface SavedQueryResultsProps {
  hits: readonly SavedQueryHit[];
  display: SavedQueryDisplay;
  truncated: boolean;
  /** Shown instead of the list when there is nothing. */
  emptyDescription?: string;
  className?: string;
  /** The hit opened last from here, marked so the way back finds it (issue #298). */
  lastOpenedId?: string | null;
  /** Told which hit is being opened, before the link navigates. */
  onOpen?: (documentId: string) => void;
  /** Told which hit the pointer or the focus rests on, for the preview beside the list. */
  onPreview?: (documentId: string) => void;
}

interface HitProps {
  hit: SavedQueryHit;
  display: SavedQueryDisplay;
  last: boolean;
  onOpen?: (documentId: string) => void;
  onPreview?: (documentId: string) => void;
}

/** The marker on the hit opened last: a word as well as a tint, so it is not colour alone. */
function LastOpened({ last }: { last: boolean }) {
  const t = useTranslations('search.results');
  if (!last) return null;
  return <span className="text-xs text-muted-foreground">{t('lastOpened')}</span>;
}

/** The snippet arrives with `<mark>` around what matched; it is rendered as text. */
function plainSnippet(snippet: string): string {
  return snippet.replace(/<\/?mark>/g, '');
}

/** The hit's place in the tree, or the name for the top level from the catalogue. */
function pathLabel(hit: SavedQueryHit, topLevel: string): string {
  return hit.path.length === 0 ? topLevel : hit.path.map((entry) => entry.title).join(' › ');
}

/** "vor 3 Stunden", in the reader's language. */
function useUpdatedLabel(): (iso: string) => string {
  const format = useFormatter();
  const now = new Date();
  return (iso) => format.relativeTime(new Date(iso), now);
}

export function SavedQueryResults({
  hits,
  display,
  truncated,
  emptyDescription,
  className,
  lastOpenedId = null,
  onOpen,
  onPreview,
}: SavedQueryResultsProps) {
  const t = useTranslations('search.results');
  const container = React.useRef<HTMLDivElement | null>(null);
  // Brought into view once per hit, so coming back to a long list lands on
  // the hit and not at its top; a later re-render does not scroll again.
  const scrolledTo = React.useRef<string | null>(null);
  const shown = lastOpenedId !== null && hits.some((hit) => hit.documentId === lastOpenedId);
  React.useEffect(() => {
    if (!shown || scrolledTo.current === lastOpenedId) return;
    scrolledTo.current = lastOpenedId;
    container.current
      ?.querySelector('[data-last-opened="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [lastOpenedId, shown]);

  if (hits.length === 0) {
    return (
      <EmptyState title={t('emptyTitle')} description={emptyDescription ?? t('emptyDescription')} />
    );
  }

  return (
    <div ref={container} className={className} data-testid="saved-query-results">
      {display.layout === 'CARDS' ? (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {hits.map((hit) => (
            <li key={hit.documentId}>
              <HitCard
                hit={hit}
                display={display}
                last={hit.documentId === lastOpenedId}
                onOpen={onOpen}
                onPreview={onPreview}
              />
            </li>
          ))}
        </ul>
      ) : display.layout === 'TABLE' ? (
        <HitTable
          hits={hits}
          display={display}
          lastOpenedId={lastOpenedId}
          onOpen={onOpen}
          onPreview={onPreview}
        />
      ) : (
        <ul className="divide-y divide-border">
          {hits.map((hit) => (
            <li key={hit.documentId}>
              <HitRow
                hit={hit}
                display={display}
                last={hit.documentId === lastOpenedId}
                onOpen={onOpen}
                onPreview={onPreview}
              />
            </li>
          ))}
        </ul>
      )}

      {truncated ? (
        <p className="mt-2 px-1 text-xs text-muted-foreground">{t('truncated')}</p>
      ) : null}
    </div>
  );
}

function HitRow({ hit, display, last, onOpen, onPreview }: HitProps) {
  const t = useTranslations('search.results');
  const updatedLabel = useUpdatedLabel();
  return (
    <Link
      href={documentHref(hit.workspaceId, hit.documentId, hit.type)}
      data-testid={`saved-query-hit-${hit.documentId}`}
      data-last-opened={last ? 'true' : undefined}
      onClick={() => onOpen?.(hit.documentId)}
      onMouseEnter={() => onPreview?.(hit.documentId)}
      onFocus={() => onPreview?.(hit.documentId)}
      className={cn(
        'flex items-start gap-2 rounded-md px-2 py-2 hover:bg-accent/60',
        last && 'bg-accent/60',
      )}
    >
      <DocumentIcon
        icon={hit.icon}
        iconColor={hit.iconColor}
        type={hit.type}
        className="mt-0.5 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{hit.title}</span>
          {display.showUpdatedAt ? (
            <span className="exocortex-numeric text-xs text-muted-foreground">
              {updatedLabel(hit.updatedAt)}
            </span>
          ) : null}
          {hit.archivedAt === null ? null : (
            <span className="text-xs text-muted-foreground">{t('inTrash')}</span>
          )}
          <LastOpened last={last} />
        </span>
        {display.showPath ? (
          <span className="block truncate text-xs text-muted-foreground">
            {pathLabel(hit, t('topLevel'))}
          </span>
        ) : null}
        {display.showSnippet && hit.snippet.length > 0 ? (
          <span className="mt-0.5 block line-clamp-2 text-sm text-muted-foreground">
            {plainSnippet(hit.snippet)}
          </span>
        ) : null}
      </span>
    </Link>
  );
}

function HitCard({ hit, display, last, onOpen, onPreview }: HitProps) {
  const t = useTranslations('search.results');
  const updatedLabel = useUpdatedLabel();
  return (
    <Link
      href={documentHref(hit.workspaceId, hit.documentId, hit.type)}
      data-testid={`saved-query-hit-${hit.documentId}`}
      data-last-opened={last ? 'true' : undefined}
      onClick={() => onOpen?.(hit.documentId)}
      onMouseEnter={() => onPreview?.(hit.documentId)}
      onFocus={() => onPreview?.(hit.documentId)}
      className={cn(
        'flex h-full flex-col gap-1 rounded-md border border-border p-3',
        'hover:border-primary/40 hover:bg-accent/40',
        last && 'border-primary/40 bg-accent/40',
      )}
    >
      <span className="flex items-center gap-2">
        <DocumentIcon
          icon={hit.icon}
          iconColor={hit.iconColor}
          type={hit.type}
          className="shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate font-medium">{hit.title}</span>
        <LastOpened last={last} />
      </span>
      {display.showPath ? (
        <span className="truncate text-xs text-muted-foreground">
          {pathLabel(hit, t('topLevel'))}
        </span>
      ) : null}
      {display.showSnippet && hit.snippet.length > 0 ? (
        <span className="line-clamp-3 text-sm text-muted-foreground">
          {plainSnippet(hit.snippet)}
        </span>
      ) : null}
      {display.showUpdatedAt ? (
        <span className="exocortex-numeric mt-auto pt-1 text-xs text-muted-foreground">
          {updatedLabel(hit.updatedAt)}
        </span>
      ) : null}
    </Link>
  );
}

function HitTable({
  hits,
  display,
  lastOpenedId,
  onOpen,
  onPreview,
}: {
  hits: readonly SavedQueryHit[];
  display: SavedQueryDisplay;
  lastOpenedId: string | null;
  onOpen?: (documentId: string) => void;
  onPreview?: (documentId: string) => void;
}) {
  const t = useTranslations('search.results');
  const updatedLabel = useUpdatedLabel();
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-left text-xs text-muted-foreground uppercase">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              {t('columnPage')}
            </th>
            {display.showPath ? (
              <th scope="col" className="px-3 py-2 font-medium">
                {t('columnPath')}
              </th>
            ) : null}
            {display.showUpdatedAt ? (
              <th scope="col" className="px-3 py-2 font-medium">
                {t('columnUpdated')}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {hits.map((hit) => (
            <tr
              key={hit.documentId}
              className={cn(
                'hover:bg-accent/40',
                hit.documentId === lastOpenedId && 'bg-accent/40',
              )}
            >
              <td className="px-3 py-2">
                <Link
                  href={documentHref(hit.workspaceId, hit.documentId, hit.type)}
                  data-testid={`saved-query-hit-${hit.documentId}`}
                  data-last-opened={hit.documentId === lastOpenedId ? 'true' : undefined}
                  onClick={() => onOpen?.(hit.documentId)}
                  onMouseEnter={() => onPreview?.(hit.documentId)}
                  onFocus={() => onPreview?.(hit.documentId)}
                  className="flex items-center gap-2"
                >
                  <DocumentIcon
                    icon={hit.icon}
                    iconColor={hit.iconColor}
                    type={hit.type}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 truncate">{hit.title}</span>
                  <LastOpened last={hit.documentId === lastOpenedId} />
                </Link>
              </td>
              {display.showPath ? (
                <td className="px-3 py-2 text-xs text-muted-foreground">
                  {pathLabel(hit, t('topLevel'))}
                </td>
              ) : null}
              {display.showUpdatedAt ? (
                <td className="exocortex-numeric px-3 py-2 text-xs text-muted-foreground">
                  {updatedLabel(hit.updatedAt)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
