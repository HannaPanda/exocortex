'use client';

import { type NodeViewProps } from '@tiptap/core';
import { NodeViewWrapper } from '@tiptap/react';
import { ExternalLinkIcon, RefreshCwIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { Button, EmptyState, LoadingState } from '@exocortex/ui';

import { DatabaseEmbedPromptContext } from '@/components/editor/database-embed-context';
import { useDocument } from '@/lib/api/document-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { DatabaseShell } from './database-shell';

interface DatabaseEmbedNodeViewProps extends NodeViewProps {
  workspaceId: string;
}

/**
 * React node view for the `databaseEmbed` node (`packages/editor/src/database-embed.ts`).
 *
 * Wraps the same `DatabaseShell` the full-page database view uses, so filters,
 * sorting, inline cell edits and adding a row work identically here. See
 * `docs/editor-extensions.md` for why this is the one node whose rendering
 * lives entirely in `apps/web` instead of as plain DOM in `packages/editor`.
 */
export function DatabaseEmbedNodeView({
  node,
  updateAttributes,
  editor,
  workspaceId,
}: DatabaseEmbedNodeViewProps) {
  const documentId = typeof node.attrs.documentId === 'string' ? node.attrs.documentId : '';
  const viewId = typeof node.attrs.viewId === 'string' ? node.attrs.viewId : undefined;
  const frozenTitle = typeof node.attrs.title === 'string' ? node.attrs.title : '';

  const t = useTranslations('database.embed');
  const doc = useDocument(documentId.length > 0 ? documentId : undefined);
  const askDatabase = React.useContext(DatabaseEmbedPromptContext);
  const editable = editor.isEditable;
  const hrefs = useDocumentHrefs();

  const pickDatabase = async (): Promise<void> => {
    const picked = await askDatabase?.current?.();
    if (picked === null || picked === undefined) return;
    updateAttributes({ documentId: picked.documentId, title: picked.title, viewId: null });
  };

  const title = doc.data?.title ?? (frozenTitle.length > 0 ? frozenTitle : t('fallbackTitle'));
  const missing = documentId.length === 0 || doc.isError;

  return (
    <NodeViewWrapper className="exocortex-database-embed" contentEditable={false}>
      <div className="embed-header">
        <span className="embed-title">{title}</span>
        <div className="embed-actions">
          {missing ? null : (
            <Link href={hrefs.href(workspaceId, documentId)} className="embed-action">
              <ExternalLinkIcon aria-hidden />
              {t('openOwnPage')}
            </Link>
          )}
          {editable ? (
            <Button
              variant="ghost"
              size="sm"
              className="embed-action"
              onClick={() => void pickDatabase()}
            >
              <RefreshCwIcon aria-hidden />
              {t('switchDatabase')}
            </Button>
          ) : null}
        </div>
      </div>

      {missing ? (
        <EmptyState
          title={t('noneTitle')}
          description={documentId.length === 0 ? t('chooseDescription') : t('notFoundDescription')}
          action={editable ? { label: t('choose'), onClick: () => void pickDatabase() } : undefined}
        />
      ) : doc.isPending ? (
        // As many rows as the shell's own loading state, which follows this
        // one: the held space then does not change between the two (#336).
        <LoadingState variant="skeleton" rows={5} label={t('loading')} />
      ) : (
        <DatabaseShell
          workspaceId={workspaceId}
          documentId={documentId}
          readOnly={!editable}
          activeViewId={viewId}
          onActiveViewChange={(nextViewId) => updateAttributes({ viewId: nextViewId })}
        />
      )}
    </NodeViewWrapper>
  );
}
