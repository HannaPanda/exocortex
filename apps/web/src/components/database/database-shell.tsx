'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseView, type OverviewPinTarget } from '@exocortex/contracts';
import { EmptyState, ErrorState, LoadingState } from '@exocortex/ui';

import { PageDescription, usePageDescription } from '@/components/document/page-description';
import { useDatabaseCommands } from '@/components/palette/database-commands';
import { useOverviewPinCommand } from '@/components/palette/overview-commands';
import {
  useCreateDatabaseView,
  useDatabaseProperties,
  useDatabaseViews,
} from '@/lib/api/database-queries';
import { useInSharedView } from '@/lib/document-href-context';
import { usePageRealtime } from '@/lib/realtime/realtime-provider';

import { BoardView } from './board-view';
import { CalendarView } from './calendar-view';
import { DATABASE_FRAME_ATTRIBUTE } from './column-fit';
import { FilterSortBar } from './filter-sort-bar';
import { GalleryView } from './gallery-view';
import { TableView } from './table-view';
import { ViewTabs } from './view-tabs';

interface DatabaseShellProps {
  workspaceId: string;
  documentId: string;
  readOnly: boolean;
  /**
   * Controls which view is shown, for a caller that needs to persist the
   * choice itself (the database embed node view stores it in the Tiptap node
   * attribute, so it survives a reload). Omit both for the default,
   * uncontrolled behaviour (the full-page database view keeps its own state).
   */
  activeViewId?: string;
  onActiveViewChange?: (viewId: string) => void;
  /**
   * Called with the view that is actually being shown, including the fallback
   * this component applies when the selected one is missing. Only the full-page
   * database view passes this: an embedded database is a block inside a page,
   * not the page itself, and must not claim to be the page's context.
   */
  onActiveViewResolved?: (viewId: string) => void;
  /**
   * Shows this one view and nothing else (issue #432): the box pinned to a
   * workspace's start page. No tabs to switch to another view, no database
   * description, no default view made on the side, and a view that is gone
   * is said rather than replaced by the first one.
   */
  pinnedViewId?: string;
}

/**
 * Renders a `Document` with `type: 'COLLECTION'`: view tabs, a filter/sort
 * bar for the active view, and the view itself (Table/Board/Gallery/Calendar
 * — all four share the same query engine via `useDatabaseRows`, differing
 * only in how they lay the same rows out).
 */
export function DatabaseShell({
  workspaceId,
  documentId,
  readOnly,
  activeViewId: controlledActiveViewId,
  onActiveViewChange,
  onActiveViewResolved,
  pinnedViewId,
}: DatabaseShellProps) {
  const t = useTranslations('database.shell');
  // A reader through a grant hears this database's changes page by page,
  // since the workspace room is closed to them (issue #315).
  const inSharedView = useInSharedView();
  usePageRealtime(documentId, inSharedView);
  const properties = useDatabaseProperties(documentId);
  const views = useDatabaseViews(documentId);
  const description = usePageDescription(workspaceId, documentId);
  const [uncontrolledActiveViewId, setUncontrolledActiveViewId] = React.useState<
    string | undefined
  >(undefined);
  const activeViewId = pinnedViewId ?? controlledActiveViewId ?? uncontrolledActiveViewId;
  const setActiveViewId = onActiveViewChange ?? setUncontrolledActiveViewId;

  // A pinned box shows the view it names and makes none of its own.
  useEnsuredDefaultView(documentId, views.data, { readOnly, pinned: pinnedViewId !== undefined });

  // Derived the same way as `activeView` below, but readable before the early
  // returns so the effect that publishes it is not conditional.
  const resolvedViewId =
    ((views.data ?? []).find((view) => view.id === activeViewId) ?? views.data?.[0])?.id ?? null;
  React.useEffect(() => {
    if (resolvedViewId === null) return;
    onActiveViewResolved?.(resolvedViewId);
  }, [resolvedViewId, onActiveViewResolved]);

  // Only the full-page database publishes its view, and only it offers
  // commands: an embedded one is a block in somebody's text.
  useDatabaseCommands({
    documentId,
    views: views.data,
    activeViewId: resolvedViewId,
    onSelectView: setActiveViewId,
    readOnly,
    enabled: onActiveViewResolved !== undefined,
    description,
    properties: properties.data,
  });

  // Like the other commands, only on the database's own page.
  useViewPinCommand(workspaceId, documentId, resolvedViewId, {
    ownPage: onActiveViewResolved !== undefined,
    inSharedView,
  });

  if (properties.isPending || views.isPending) {
    return <LoadingState variant="skeleton" rows={5} label={t('loading')} />;
  }
  if (properties.isError || views.isError) {
    return (
      <ErrorState
        title={t('loadFailed')}
        onRetry={() => {
          void properties.refetch();
          void views.refetch();
        }}
      />
    );
  }

  // Derived, not state: falls back to the first view whenever the explicitly
  // selected one is missing (initial load, or it was just deleted), without an
  // effect to keep the two in sync.
  const activeView = pickView(views.data, activeViewId, pinnedViewId !== undefined);

  if (activeView === undefined) {
    return pinnedViewId === undefined ? (
      <LoadingState variant="skeleton" rows={5} label={t('creatingView')} />
    ) : (
      <EmptyState title={t('viewGoneTitle')} description={t('viewGoneDescription')} />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="database-shell"
      {...{ [DATABASE_FRAME_ATTRIBUTE]: '' }}
    >
      {pinnedViewId === undefined ? (
        <ShellHeader
          workspaceId={workspaceId}
          documentId={documentId}
          views={views.data}
          activeViewId={activeView.id}
          onSelect={setActiveViewId}
          readOnly={readOnly}
          description={description}
          inSharedView={inSharedView}
        />
      ) : null}
      <FilterSortBar
        documentId={documentId}
        workspaceId={workspaceId}
        view={activeView}
        properties={properties.data}
        readOnly={readOnly}
      />

      {activeView.type === 'TABLE' ? (
        <TableView
          workspaceId={workspaceId}
          documentId={documentId}
          view={activeView}
          properties={properties.data}
          readOnly={readOnly}
          paletteEnabled={onActiveViewResolved !== undefined}
        />
      ) : null}
      {activeView.type === 'BOARD' ? (
        <BoardView
          workspaceId={workspaceId}
          documentId={documentId}
          view={activeView}
          properties={properties.data}
          readOnly={readOnly}
        />
      ) : null}
      {activeView.type === 'GALLERY' ? (
        <GalleryView
          workspaceId={workspaceId}
          documentId={documentId}
          view={activeView}
          properties={properties.data}
          readOnly={readOnly}
        />
      ) : null}
      {activeView.type === 'CALENDAR' ? (
        <CalendarView
          workspaceId={workspaceId}
          documentId={documentId}
          view={activeView}
          properties={properties.data}
          readOnly={readOnly}
        />
      ) : null}
    </div>
  );
}

/**
 * The view to draw: the chosen one, else the first. A pinned box (issue #432)
 * has no "else": a view that is gone is said, not swapped for another.
 */
function pickView(
  views: readonly DatabaseView[],
  activeViewId: string | undefined,
  pinned: boolean,
): DatabaseView | undefined {
  const chosen =
    activeViewId === undefined ? undefined : views.find((view) => view.id === activeViewId);
  return pinned ? chosen : (chosen ?? views[0]);
}

/**
 * Every database needs at least one view to be usable; create a default one
 * the first time a COLLECTION document is opened with none, the same way
 * Notion never shows a database without a view.
 */
function useEnsuredDefaultView(
  documentId: string,
  views: readonly DatabaseView[] | undefined,
  { readOnly, pinned }: { readOnly: boolean; pinned: boolean },
): void {
  const enabled = !readOnly && !pinned;
  const tViewTypes = useTranslations('database.viewTypes');
  const createView = useCreateDatabaseView(documentId);
  const ensured = React.useRef(false);
  React.useEffect(() => {
    if (!enabled || views === undefined || views.length > 0 || ensured.current) return;
    ensured.current = true;
    createView.mutate({ type: 'TABLE', name: tViewTypes('TABLE') });
  }, [enabled, views, createView, tViewTypes]);
}

/** "Ansicht an Startseite anheften" for the database's open view (issue #432). */
function useViewPinCommand(
  workspaceId: string,
  documentId: string,
  viewId: string | null,
  { ownPage, inSharedView }: { ownPage: boolean; inSharedView: boolean },
): void {
  const target = React.useMemo<OverviewPinTarget | null>(
    () => (viewId === null ? null : { kind: 'database_view', databaseId: documentId, viewId }),
    [documentId, viewId],
  );
  useOverviewPinCommand('view', ownPage && !inSharedView ? workspaceId : undefined, target);
}

/** The description and the view tabs above the view; a pinned box has neither. */
function ShellHeader({
  workspaceId,
  documentId,
  views,
  activeViewId,
  onSelect,
  readOnly,
  description,
  inSharedView,
}: {
  workspaceId: string;
  documentId: string;
  views: DatabaseView[];
  activeViewId: string;
  onSelect: (viewId: string) => void;
  readOnly: boolean;
  description: ReturnType<typeof usePageDescription>;
  inSharedView: boolean;
}) {
  return (
    <>
      <PageDescription state={description} className="px-3 pt-2" />
      <ViewTabs
        documentId={documentId}
        views={views}
        activeViewId={activeViewId}
        onSelect={onSelect}
        readOnly={readOnly}
        description={description}
        // The view menu offers "An Startseite anheften" (issue #432); a
        // reader through a share has no start page here.
        pinWorkspaceId={inSharedView ? undefined : workspaceId}
      />
    </>
  );
}
