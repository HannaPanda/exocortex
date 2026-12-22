'use client';

import { ExternalLinkIcon, LinkIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { type SavedQueryHit } from '@exocortex/contracts';
import { Button, ErrorState, LoadingState } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { ReadOnlyDocument } from '@/components/editor/read-only-document';
import { CopyPageLinkStatus, useCopyPageLink } from '@/components/shell/copy-page-link';
import { useDocumentFragment } from '@/lib/api/transclusion-queries';
import { searchHitHref } from '@/lib/document-href';

/** What a preview needs of a hit; a search result and a recent page both have it. */
export type SearchPreviewHit = Pick<
  SavedQueryHit,
  'documentId' | 'workspaceId' | 'type' | 'title' | 'icon' | 'iconColor' | 'snippet' | 'attachment'
>;

/**
 * The whole page behind a hit, beside the list (issue #298).
 *
 * Read through the fragment route a transclusion already uses (ADR-045) and
 * drawn by `ReadOnlyDocument`, the canonical schema without node views: so a
 * preview opens no collaboration session, cannot be typed into, and asks no
 * database for its rows. It runs as the reader, like the list beside it.
 */
export function SearchPreview({ hit }: { hit: SearchPreviewHit | null }) {
  const t = useTranslations('search.preview');
  if (hit === null) {
    return <p className="p-4 text-sm text-muted-foreground">{t('idle')}</p>;
  }
  return <HitPreview key={hit.documentId} hit={hit} />;
}

function HitPreview({ hit }: { hit: SearchPreviewHit }) {
  const t = useTranslations('search.preview');
  const isPage = hit.type === 'PAGE';
  const fragment = useDocumentFragment(isPage ? hit.documentId : null, null);
  const link = useCopyPageLink({
    workspaceId: hit.workspaceId,
    documentId: hit.documentId,
    type: hit.type,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="search-preview">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <DocumentIcon
          icon={hit.icon}
          iconColor={hit.iconColor}
          type={hit.type}
          className="shrink-0 text-muted-foreground"
        />
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{hit.title}</h3>
        <CopyPageLinkStatus state={link.state} />
        <Button
          variant="ghost"
          size="sm"
          data-testid="search-preview-copy-link"
          onClick={link.copy}
        >
          <LinkIcon aria-hidden />
          {t('copyLink')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid="search-preview-open"
          render={<Link href={searchHitHref(hit)} />}
        >
          <ExternalLinkIcon aria-hidden />
          {t('open')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {!isPage ? (
          <p className="text-sm text-muted-foreground">{t('notAPage')}</p>
        ) : fragment.isPending ? (
          <LoadingState variant="skeleton" rows={6} label={t('loading')} />
        ) : fragment.isError ? (
          <ErrorState title={t('failed')} onRetry={() => void fragment.refetch()} />
        ) : (
          <ReadOnlyDocument content={fragment.data.proseMirrorJson} />
        )}
      </div>
    </div>
  );
}
