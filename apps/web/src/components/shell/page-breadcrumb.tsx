'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentDetail, type DocumentTreeNode } from '@exocortex/contracts';
import { TruncatedText } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { PathLevelMenu } from './path-level-menu';
import { type PathLevel, pathLevels } from './path-levels';

/**
 * Where the page sits, as a line of links.
 *
 * Its own component, and since issue #97 its own file, because a breadcrumb is
 * the one part of the top bar that is pure rendering: it holds no state and
 * calls nothing.
 *
 * `breadcrumb` is already cut for a reader who is here through a share (issue
 * #83, ADR-044) -- the API stops it at the shared page -- so nothing here has
 * to know that shares exist.
 *
 * Since issue #373 every separator opens the level it leads into, out of the
 * sidebar's tree (`path-levels.ts`); without a tree, as for a reader through a
 * share, the separators stay plain slashes.
 */
const STEP =
  'flex max-w-32 items-center gap-1 truncate hover:text-foreground pointer-coarse:min-w-11 pointer-coarse:justify-center pointer-coarse:self-stretch';

export function PageBreadcrumb({
  workspaceId,
  workspaceName,
  detail,
  tree,
}: {
  workspaceId: string;
  workspaceName: string | undefined;
  detail: DocumentDetail;
  /** The sidebar's tree (`rows: 'count'`); absent while it loads and through a share. */
  tree: readonly DocumentTreeNode[] | undefined;
}) {
  const t = useTranslations('shell.pageBreadcrumb');
  const hrefs = useDocumentHrefs();
  const levels = React.useMemo(() => pathLevels(detail, tree), [detail, tree]);
  const separator = (level: PathLevel | null | undefined, above: string): React.ReactNode =>
    level === null || level === undefined ? (
      <span aria-hidden>/</span>
    ) : (
      <PathLevelMenu workspaceId={workspaceId} level={level} label={above} />
    );
  return (
    <nav
      aria-label={t('label')}
      // On a touch screen the path fills the height of its bar and every step
      // is at least 44 px wide, so a finger can hit it (issue #354).
      className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground pointer-coarse:-my-2 pointer-coarse:self-stretch"
    >
      {/* The workspace starts the path, so its overview is one click away
          instead of two through the switcher. It is skipped while the list
          is still loading rather than shown under a placeholder name. */}
      {workspaceName === undefined ? null : (
        <>
          <Link
            href={`/arbeitsbereich/${workspaceId}`}
            className={STEP}
            data-testid="breadcrumb-workspace"
          >
            <TruncatedText text={workspaceName} side="bottom" />
          </Link>
          {separator(levels[0], t('topLevel'))}
        </>
      )}
      {detail.breadcrumb.map((entry, index) => (
        <React.Fragment key={entry.id}>
          <Link href={hrefs.href(workspaceId, entry.id)} className={STEP}>
            {/* Only a chosen symbol, never the default one: a path is a line
                  of text, and a file icon in front of every step would say
                  nothing the path does not already say. */}
            {entry.icon === null ? null : (
              <DocumentIcon
                icon={entry.icon}
                iconColor={entry.iconColor}
                type="PAGE"
                className="size-3.5 text-xs"
              />
            )}
            <TruncatedText text={entry.title} side="bottom" />
          </Link>
          {separator(
            levels[index + 1],
            t('below', { title: entry.title.trim() === '' ? t('untitled') : entry.title }),
          )}
        </React.Fragment>
      ))}
      <TruncatedText text={detail.title} side="bottom" className="max-w-40 text-foreground" />
    </nav>
  );
}
