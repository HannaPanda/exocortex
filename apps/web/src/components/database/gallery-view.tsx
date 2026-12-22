'use client';

import { ImageIcon, PlusIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseRowFile,
  type DatabaseView,
  isAttachmentImageSource,
} from '@exocortex/contracts';
import { Button, EmptyState, ErrorState, LoadingState } from '@exocortex/ui';

import { useCreateDatabaseRow, useDatabaseRows } from '@/lib/api/database-queries';

import { PropertyValueDisplay } from './cells';
import { MoreRows, useGrowingRows } from './more-rows';
import { RowPeekLink, useRowPeek, useRowPeekOrder } from './row-peek';

interface GalleryViewProps {
  workspaceId: string;
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  readOnly: boolean;
}

/**
 * The first picture among a FILES value's files (issue #245): a cell may hold
 * a PDF before the photo, and a PDF is no cover. Without the row's `files`
 * nothing is known about the ids, and the first one is tried.
 */
function coverImageOf(
  ids: readonly string[],
  files: readonly DatabaseRowFile[] | undefined,
): string | undefined {
  if (files === undefined) return ids[0];
  const pictures = new Set(
    files.filter((file) => isAttachmentImageSource(file.mimeType)).map((file) => file.id),
  );
  return ids.find((id) => pictures.has(id));
}

/** One card, drawn again only when it changed: a gallery holds every loaded row. */
const GalleryCard = React.memo(function GalleryCard({
  workspaceId,
  row,
  coverPropertyId,
  properties,
}: {
  workspaceId: string;
  row: DatabaseRow;
  coverPropertyId: string | undefined;
  properties: readonly DatabaseProperty[];
}) {
  const coverValue =
    coverPropertyId === undefined
      ? null
      : row.values.find((entry) => entry.propertyId === coverPropertyId)?.value;
  const coverAttachmentId = Array.isArray(coverValue)
    ? coverImageOf(coverValue, row.files)
    : undefined;

  return (
    <RowPeekLink
      workspaceId={workspaceId}
      rowId={row.document.id}
      className="flex flex-col overflow-hidden rounded-lg border border-border bg-card hover:border-border-strong aria-[current=true]:border-border-strong"
    >
      <div className="flex aspect-video items-center justify-center bg-surface text-muted-foreground">
        {coverAttachmentId !== undefined ? (
          // oxlint-disable-next-line nextjs/no-img-element -- attachment ids are arbitrary user uploads, not build-time-known assets next/image can optimize.
          <img
            // A grid of thumbnails is where the full-size originals hurt
            // most; the route serves the original when no preview exists.
            src={`/api/attachments/${coverAttachmentId}/download?variant=preview`}
            alt=""
            className="size-full object-cover"
          />
        ) : (
          <ImageIcon className="size-6" />
        )}
      </div>
      <div className="flex flex-col gap-1 p-2.5">
        <span className="truncate text-sm font-medium">{row.document.title}</span>
        {properties.map((property) => {
          const value = row.values.find((entry) => entry.propertyId === property.id)?.value ?? null;
          return (
            <PropertyValueDisplay key={property.id} property={property} value={value} row={row} />
          );
        })}
      </div>
    </RowPeekLink>
  );
});

/**
 * Card grid. Cover comes from `view.config.coverPropertyId` (a FILES
 * property): its first picture, shown through the attachment download route.
 */
export function GalleryView({
  workspaceId,
  documentId,
  view,
  properties,
  readOnly,
}: GalleryViewProps) {
  const t = useTranslations('database.gallery');
  const tRows = useTranslations('database.rows');
  const rowsQuery = useDatabaseRows(documentId, view.id);
  const createRow = useCreateDatabaseRow(documentId);
  const peek = useRowPeek();
  // The panel steps through the cards in the gallery's order (issue #332).
  const rowOrder = React.useMemo(
    () => rowsQuery.rows.map((row) => row.document.id),
    [rowsQuery.rows],
  );
  useRowPeekOrder(rowOrder);

  const rows = useGrowingRows(rowsQuery.rows);
  const coverProperty = properties.find((property) => property.id === view.config.coverPropertyId);
  const otherProperties = React.useMemo(
    () => properties.filter((property) => property.id !== coverProperty?.id).slice(0, 3),
    [coverProperty?.id, properties],
  );

  if (rowsQuery.isPending) return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  if (rowsQuery.isError) return <ErrorState title={t('loadFailed')} onRetry={rowsQuery.refetch} />;

  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
        {rows.map((row) => (
          <GalleryCard
            key={row.document.id}
            workspaceId={workspaceId}
            row={row}
            coverPropertyId={coverProperty?.id}
            properties={otherProperties}
          />
        ))}
      </div>

      <MoreRows query={rowsQuery} />

      {rows.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
      ) : null}

      {readOnly ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 text-muted-foreground"
          // A new card opens beside the gallery, its name selected (#239).
          onClick={() =>
            void createRow
              .mutateAsync({ title: tRows('untitled'), values: [] })
              .then((created) => peek?.open(created.document.id, { selectTitle: true }))
          }
        >
          <PlusIcon /> {t('newCard')}
        </Button>
      )}
    </div>
  );
}
