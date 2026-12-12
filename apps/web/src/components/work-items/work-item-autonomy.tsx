'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { MAX_AUTONOMOUS_PAGES, type WorkItemDetail } from '@exocortex/contracts';
import { Label } from '@exocortex/ui';

import { WorkflowPagePicker } from '@/components/workflows/workflow-page-picker';
import { useFormatter } from '@/lib/formatter';
import { useSetWorkItemAutonomy } from '@/lib/api/work-item-queries';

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
  const onChange = React.useCallback(
    (ids: string[]) => set.mutate({ workItemId: item.id, request: { pageIds: ids } }),
    [item.id, set],
  );

  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2" data-testid="work-item-autonomy">
      <Label>{t('label')}</Label>
      <p className="text-sm" data-testid="work-item-autonomy-mode">
        {autonomy.mode === 'scoped' ? t('scoped', { count: autonomy.pages.length }) : t('strict')}
      </p>
      {canWrite ? (
        <WorkflowPagePicker
          workspaceId={item.workspaceId}
          value={pageIds}
          max={MAX_AUTONOMOUS_PAGES}
          onChange={onChange}
          label={t('pages')}
          testId="work-item-autonomy-pages"
        />
      ) : (
        <ul className="text-sm" aria-label={t('pages')}>
          {autonomy.pages.map((page) => (
            <li key={page.id}>{page.title ?? t('pageGone')}</li>
          ))}
        </ul>
      )}
      <p className="text-meta text-muted-foreground">{t('help')}</p>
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
