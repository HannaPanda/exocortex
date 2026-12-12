'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  MAX_AUTONOMOUS_PAGES,
  MAX_AUTONOMOUS_SUBTREES,
  type WorkItemDetail,
} from '@exocortex/contracts';
import { Label } from '@exocortex/ui';

import { WorkflowPagePicker } from '@/components/workflows/workflow-page-picker';
import { useSetWorkItemAutonomy } from '@/lib/api/work-item-queries';
import { useFormatter } from '@/lib/formatter';

/**
 * Scoped autonomy (issue #208, ADR-118): the pages a person grants this
 * work's runs to write by themselves, even after reading the web or a
 * foreign document. No page is Strict, the default. What the grant allows is
 * said in words beside it, and what would still hold a run back, because a
 * grant nobody can see the effect of is a grant nobody can judge.
 */
export function WorkItemAutonomy({ item, canWrite }: { item: WorkItemDetail; canWrite: boolean }) {
  const t = useTranslations('workItems.autonomy');
  const format = useFormatter();
  const set = useSetWorkItemAutonomy(item.workspaceId);
  const { autonomy } = item;
  const pageIds = React.useMemo(() => autonomy.pages.map((page) => page.id), [autonomy.pages]);
  const subtreeIds = React.useMemo(
    () => autonomy.subtrees.map((page) => page.id),
    [autonomy.subtrees],
  );
  // The request is the whole grant (issue #397): changing one list sends the other as it is.
  const onPagesChange = React.useCallback(
    (ids: string[]) => set.mutate({ workItemId: item.id, request: { pageIds: ids, subtreeIds } }),
    [item.id, set, subtreeIds],
  );
  const onSubtreesChange = React.useCallback(
    (ids: string[]) => set.mutate({ workItemId: item.id, request: { pageIds, subtreeIds: ids } }),
    [item.id, set, pageIds],
  );
  const granted = autonomy.pages.length + autonomy.subtrees.length;

  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2" data-testid="work-item-autonomy">
      <Label>{t('label')}</Label>
      <p className="text-sm" data-testid="work-item-autonomy-mode">
        {autonomy.mode === 'scoped' ? t('scoped', { count: granted }) : t('strict')}
      </p>
      <GrantList
        title={t('pages')}
        pages={autonomy.pages}
        canWrite={canWrite}
        picker={
          <WorkflowPagePicker
            workspaceId={item.workspaceId}
            value={pageIds}
            max={MAX_AUTONOMOUS_PAGES}
            onChange={onPagesChange}
            label={t('pages')}
            testId="work-item-autonomy-pages"
          />
        }
      />
      <GrantList
        title={t('subtrees')}
        pages={autonomy.subtrees}
        canWrite={canWrite}
        note={t('subtreesHelp', { count: autonomy.newPagesPerRun })}
        picker={
          <WorkflowPagePicker
            workspaceId={item.workspaceId}
            value={subtreeIds}
            max={MAX_AUTONOMOUS_SUBTREES}
            onChange={onSubtreesChange}
            label={t('subtrees')}
            testId="work-item-autonomy-subtrees"
          />
        }
      />
      <p className="text-meta text-muted-foreground">{t('help')}</p>
      {autonomy.mode === 'strict' ? null : (
        <p className="text-meta text-muted-foreground" data-testid="work-item-autonomy-review">
          {t(`review.${autonomy.review}`)}
        </p>
      )}
      {autonomy.blockedBy === null || autonomy.mode === 'strict' ? null : (
        <p className="text-meta text-warning" data-testid="work-item-autonomy-blocked">
          {t(`blocked.${autonomy.blockedBy}`)}
        </p>
      )}
      {autonomy.grantedBy === null || autonomy.grantedAt === null ? null : (
        <p className="text-meta text-muted-foreground">
          {t('grantedBy', {
            name: autonomy.grantedBy.name,
            when: format.dateTime(new Date(autonomy.grantedAt), {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
          })}
        </p>
      )}
      {set.error === null ? null : (
        <p className="text-sm text-destructive-text" role="alert">
          {set.error.message}
        </p>
      )}
    </div>
  );
}

/**
 * One list of the grant: single pages, or subtrees with everything under
 * them (issue #397). Editable through the page picker; read as titles by a
 * reader who may not change the work item.
 */
function GrantList({
  title,
  pages,
  canWrite,
  note,
  picker,
}: {
  title: string;
  pages: WorkItemDetail['autonomy']['pages'];
  canWrite: boolean;
  note?: string;
  picker: React.ReactNode;
}) {
  const t = useTranslations('workItems.autonomy');
  return (
    <div className="flex flex-col gap-1">
      <p className="text-meta font-medium text-muted-foreground">{title}</p>
      {canWrite ? (
        picker
      ) : pages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('none')}</p>
      ) : (
        <ul className="text-sm" aria-label={title}>
          {pages.map((page) => (
            <li key={page.id}>{page.title ?? t('pageGone')}</li>
          ))}
        </ul>
      )}
      {note === undefined ? null : <p className="text-meta text-muted-foreground">{note}</p>}
    </div>
  );
}
