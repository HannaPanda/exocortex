'use client';

import { ExternalLinkIcon, PinOffIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type OverviewPin } from '@exocortex/contracts';
import { EmptyState, ErrorState, LoadingState, SectionRule } from '@exocortex/ui';

import { DatabaseShell } from '@/components/database/database-shell';
import { ReadOnlyDocument } from '@/components/editor/read-only-document';
import { SavedQueryResults } from '@/components/search/saved-query-results';
import { useDocument } from '@/lib/api/document-queries';
import { useSavedQuery, useSavedQueryResults } from '@/lib/api/saved-query-queries';
import { useDocumentFragment } from '@/lib/api/transclusion-queries';
import { useSeenOnce } from '@/lib/seen-once';

type PinsT = ReturnType<typeof useTranslations<'shell.overviewPins'>>;

/** How many hits a pinned saved query shows before "Alle Treffer". */
const QUERY_LIMIT = 10;

/** What a pinned box is called: its target's title, or that it is gone. */
export function pinLabel(pin: OverviewPin, t: PinsT): string {
  if (!pin.available) return t('unavailableTitle');
  const title = pin.title === null || pin.title.trim() === '' ? t('untitled') : pin.title;
  return pin.detail === null ? title : t('withDetail', { title, detail: pin.detail });
}

/** Where the box's "Öffnen" goes: the whole thing it shows a part of. */
function pinHref(workspaceId: string, pin: OverviewPin): string {
  const base = `/arbeitsbereich/${workspaceId}`;
  switch (pin.target.kind) {
    case 'database_view':
      return `${base}/seite/${pin.target.databaseId}`;
    case 'saved_query':
      return `${base}/suche/${pin.target.savedQueryId}`;
    case 'page':
      return pin.target.blockId === null
        ? `${base}/seite/${pin.target.documentId}`
        : `${base}/seite/${pin.target.documentId}#${pin.target.blockId}`;
  }
}

/**
 * One box pinned to the start page (issue #432).
 *
 * The box holds a reference and shows content it does not own, read as the
 * person looking: the same components and routes the target's own page uses,
 * so a board moves its cards here exactly as there, and nothing appears that
 * opening the target would not show. Its content is asked for only once the
 * box comes near the screen, and every box asks on its own, so a slow one
 * holds up nobody.
 */
export function OverviewPinnedBox({
  workspaceId,
  pin,
  onRemove,
}: {
  workspaceId: string;
  pin: OverviewPin;
  onRemove: () => void;
}) {
  const t = useTranslations('shell.overviewPins');
  const [ref, seen] = useSeenOnce<HTMLElement>();
  const headingId = `overview-pin-${pin.id}`;
  return (
    <section
      ref={ref}
      className="flex min-w-0 flex-col gap-3"
      aria-labelledby={headingId}
      data-testid={`overview-pin-${pin.id}`}
    >
      <SectionRule
        action={
          pin.available ? (
            <Link
              href={pinHref(workspaceId, pin)}
              data-testid={`overview-pin-${pin.id}-open`}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              <ExternalLinkIcon className="size-3.5" aria-hidden /> {t('open')}
            </Link>
          ) : undefined
        }
      >
        <span id={headingId}>{pinLabel(pin, t)}</span>
      </SectionRule>
      {!pin.available ? (
        <Gone onRemove={onRemove} description={t('unavailableDescription')} />
      ) : !seen ? (
        <LoadingState variant="skeleton" rows={3} label={t('loading')} />
      ) : (
        <PinnedContent workspaceId={workspaceId} pin={pin} onRemove={onRemove} />
      )}
    </section>
  );
}

function Gone({ description, onRemove }: { description: string; onRemove: () => void }) {
  const t = useTranslations('shell.overviewPins');
  return (
    <EmptyState
      icon={PinOffIcon}
      title={t('unavailableTitle')}
      description={description}
      action={{ label: t('remove'), onClick: onRemove }}
    />
  );
}

function PinnedContent({
  workspaceId,
  pin,
  onRemove,
}: {
  workspaceId: string;
  pin: OverviewPin;
  onRemove: () => void;
}) {
  switch (pin.target.kind) {
    case 'database_view':
      return (
        <PinnedDatabaseView
          workspaceId={workspaceId}
          databaseId={pin.target.databaseId}
          viewId={pin.target.viewId}
          onRemove={onRemove}
        />
      );
    case 'saved_query':
      return (
        <PinnedSavedQuery
          workspaceId={workspaceId}
          savedQueryId={pin.target.savedQueryId}
          onRemove={onRemove}
        />
      );
    case 'page':
      return (
        <PinnedPage
          documentId={pin.target.documentId}
          blockId={pin.target.blockId}
          onRemove={onRemove}
        />
      );
  }
}

/**
 * The view itself, through the shell the database's own page draws: cards
 * move, a row opens beside the start page, a new row is made in place. Only
 * the one view, without tabs to the others.
 */
function PinnedDatabaseView({
  workspaceId,
  databaseId,
  viewId,
  onRemove,
}: {
  workspaceId: string;
  databaseId: string;
  viewId: string;
  onRemove: () => void;
}) {
  const t = useTranslations('shell.overviewPins');
  const database = useDocument(databaseId);
  if (database.isPending) {
    return <LoadingState variant="skeleton" rows={5} label={t('loading')} />;
  }
  if (database.isError) {
    return <Gone onRemove={onRemove} description={t('unavailableDescription')} />;
  }
  const detail = database.data;
  const readOnly = detail.archivedAt !== null || detail.access === 'read';
  return (
    <div className="flex max-h-[70vh] min-h-0 flex-col overflow-auto">
      <DatabaseShell
        workspaceId={workspaceId}
        documentId={databaseId}
        readOnly={readOnly}
        pinnedViewId={viewId}
      />
    </div>
  );
}

/** The question asked again, as the reader, with the layout it was saved with. */
function PinnedSavedQuery({
  workspaceId,
  savedQueryId,
  onRemove,
}: {
  workspaceId: string;
  savedQueryId: string;
  onRemove: () => void;
}) {
  const t = useTranslations('shell.overviewPins');
  const stored = useSavedQuery(savedQueryId);
  const results = useSavedQueryResults(savedQueryId, QUERY_LIMIT);
  if (stored.isError) {
    return <Gone onRemove={onRemove} description={t('unavailableDescription')} />;
  }
  if (stored.isPending || results.isPending) {
    return <LoadingState variant="skeleton" rows={3} label={t('loading')} />;
  }
  if (results.isError) {
    return <ErrorState title={t('queryFailed')} onRetry={() => void results.refetch()} />;
  }
  return (
    <div>
      <SavedQueryResults
        hits={results.data.results}
        display={stored.data.savedQuery.display}
        truncated={false}
        emptyDescription={t('queryEmpty')}
      />
      {results.data.truncated ? (
        <Link
          href={`/arbeitsbereich/${workspaceId}/suche/${savedQueryId}`}
          className="mt-1 block text-xs text-muted-foreground hover:text-foreground"
        >
          {t('allResults')}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * A page or one section of it, through the transclusion's read (ADR-045):
 * one route, run as the reader, rendered by the read-only editor over the
 * canonical schema, so it looks like the page itself.
 */
function PinnedPage({
  documentId,
  blockId,
  onRemove,
}: {
  documentId: string;
  blockId: string | null;
  onRemove: () => void;
}) {
  const t = useTranslations('shell.overviewPins');
  const fragment = useDocumentFragment(documentId, blockId);
  if (fragment.isPending) {
    return <LoadingState variant="skeleton" rows={3} label={t('loading')} />;
  }
  if (fragment.isError) {
    return <Gone onRemove={onRemove} description={t('unavailableDescription')} />;
  }
  if (!fragment.data.resolved) {
    return <Gone onRemove={onRemove} description={t('sectionGoneDescription')} />;
  }
  return (
    <div data-testid={`overview-pin-page-${documentId}`}>
      <ReadOnlyDocument content={fragment.data.proseMirrorJson} />
      {fragment.data.nested === 0 ? null : (
        <p className="mt-2 text-xs text-muted-foreground">
          {t('nested', { count: fragment.data.nested })}
        </p>
      )}
    </div>
  );
}
