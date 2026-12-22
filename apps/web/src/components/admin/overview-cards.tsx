import { useTranslations } from 'next-intl';

import { type AdminOverviewResponse } from '@exocortex/contracts';
import { Readout, SectionRule } from '@exocortex/ui';

import { useAdminOpsNotices } from '@/lib/api/admin-queries';
import { useFormatter } from '@/lib/formatter';
import { formatMicroUsd } from '@/lib/money';

/**
 * What this deployment holds, what it did in the last day, and what is set up.
 *
 * This screen used to be eight identical cards in a three-column grid, each a
 * caption over a `text-2xl` number. `PRODUCT.md` names "dashboard grids of
 * identical tiles" as an anti-reference in so many words, and the workspace
 * overview four hundred lines away answers the same "how is it going" question
 * with sections, rules and leaders. Two overviews, two philosophies, and the
 * generic one was what a new administrator met first.
 *
 * So it is the same vocabulary now, and the grid's missing half is put back:
 * a ranking. The live figures come first because they are the ones that change
 * and can surprise -- a deployment's user count does not move overnight, its
 * AI bill can. Stock comes second because it is what somebody looks up. The
 * configuration comes last because it only matters when something else was
 * already wrong.
 */

/**
 * A group of readouts under one rule.
 *
 * Two columns from `sm` up, because a leader needs a run of space to be a
 * leader and a 68ch column would make each row a desert. One column on a phone,
 * where the width is the constraint rather than the emptiness.
 */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <SectionRule>{title}</SectionRule>
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

/**
 * What the admins were told about the background (issue #385, ADR-111): the
 * same notices the push carried, newest first. A list
 * rather than readouts, because each is a sentence and not a figure.
 */
function OpsNotices() {
  const t = useTranslations('admin.overview');
  const format = useFormatter();
  const notices = useAdminOpsNotices();
  const list = notices.data?.notices ?? [];
  const reasons = notices.data?.fallbackReasons ?? [];
  return (
    <section className="flex flex-col gap-3" data-testid="admin-ops-notices">
      <SectionRule>{t('opsNotices')}</SectionRule>
      {reasons.length === 0 ? null : (
        <p className="text-sm text-muted-foreground" data-testid="admin-fallback-reasons">
          {t('fallbackReasons', {
            reasons: format.list(
              reasons.map(({ reason, count }) => t(`fallbackReason.${reason}`, { count })),
            ),
          })}
        </p>
      )}
      {notices.isError ? (
        <p className="text-sm text-muted-foreground">{t('opsNoticesFailed')}</p>
      ) : notices.isPending ? null : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('opsNoticesEmpty')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((notice) => (
            <li key={notice.id} className="flex flex-col gap-0.5 text-sm">
              <span className="font-medium">
                {notice.title}{' '}
                <time
                  className="font-normal text-muted-foreground tabular-nums"
                  dateTime={notice.sentAt}
                >
                  {format.dateTime(new Date(notice.sentAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </time>
              </span>
              <span className="text-muted-foreground">{notice.body}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function OverviewCards({ overview }: { overview: AdminOverviewResponse }) {
  const t = useTranslations('admin.overview');
  const format = useFormatter();
  const formatNumber = (value: number): string => format.number(value);
  return (
    // `gap-10` between groups against `gap-4` inside them, the same rhythm the
    // workspace overview uses: the space is what groups a section here, since
    // nothing is boxed.
    <div className="flex flex-col gap-10">
      <Group title={t('last24h')}>
        <Readout
          label={t('aiRuns')}
          value={formatNumber(overview.aiRunsLast24h)}
          tone="live"
          data-testid="admin-metric-ai-runs"
        />
        <Readout
          label={t('aiCost')}
          value={formatMicroUsd(format, overview.aiCostLast24hMicroUsd)}
          tone="live"
          data-testid="admin-metric-ai-cost"
        />
      </Group>

      <OpsNotices />

      <Group title={t('stock')}>
        <Readout
          label={t('users')}
          value={formatNumber(overview.userCount)}
          note={t('admins', { count: overview.adminCount })}
          data-testid="admin-metric-users"
        />
        <Readout label={t('workspaces')} value={formatNumber(overview.workspaceCount)} />
        <Readout label={t('pages')} value={formatNumber(overview.documentCount)} />
        <Readout label={t('files')} value={formatNumber(overview.attachmentCount)} />
      </Group>

      <Group title={t('configuration')}>
        <Readout
          label={t('models')}
          value={formatNumber(overview.aiModelCount)}
          note={t('modelsEnabled', { count: overview.enabledAiModelCount })}
          data-testid="admin-metric-models"
        />
        <Readout label={t('apiTokens')} value={formatNumber(overview.apiTokenCount)} />
      </Group>
    </div>
  );
}
