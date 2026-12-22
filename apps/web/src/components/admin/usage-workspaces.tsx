'use client';

import { useTranslations } from 'next-intl';

import { type AiUsageWorkspaceRow } from '@exocortex/contracts';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { useFormatter } from '@/lib/formatter';
import { formatMicroUsd } from '@/lib/money';

/**
 * What each workspace used, by kind, and whose key paid (issue #262). What a
 * person paid with a connection of their own is one line without a workspace:
 * a personal workspace names its owner.
 */
export function UsageByWorkspace({ rows }: { rows: readonly AiUsageWorkspaceRow[] }) {
  const t = useTranslations('admin.usage.workspaceTable');
  const format = useFormatter();
  return (
    <Table narrow="list" data-testid="usage-by-workspace">
      <TableCaption>{t('caption')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('workspace')}</TableHead>
          <TableHead className="text-right">{t('runs')}</TableHead>
          <TableHead className="text-right">{t('tokens')}</TableHead>
          <TableHead className="text-right">{t('deployment')}</TableHead>
          <TableHead className="text-right">{t('ownKey')}</TableHead>
          <TableHead className="text-right">{t('cost')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={`${row.workspaceId ?? 'personal'}:${row.kind ?? 'all'}`}>
            <TableCell cell="title">
              <div className="font-medium">{row.workspaceName ?? t('personal')}</div>
              <div className="text-xs text-muted-foreground">
                {row.kind === null ? t('personalHidden') : t(`kind.${row.kind}`)}
              </div>
            </TableCell>
            <TableCell label={t('runs')} className="text-right tabular-nums">
              {format.number(row.runs)}
            </TableCell>
            <TableCell label={t('tokens')} className="text-right tabular-nums">
              {format.number(row.tokens.input)} / {format.number(row.tokens.output)}
            </TableCell>
            <TableCell label={t('deployment')} className="text-right tabular-nums">
              {row.deploymentRuns === 0 ? '–' : formatMicroUsd(format, row.deploymentMicroUsd)}
            </TableCell>
            <TableCell label={t('ownKey')} className="text-right tabular-nums">
              {row.cost.ownKeyRuns === 0 ? '–' : formatMicroUsd(format, row.cost.ownKeyMicroUsd)}
            </TableCell>
            <TableCell label={t('cost')} className="text-right tabular-nums">
              {formatMicroUsd(format, row.cost.measuredMicroUsd + row.cost.estimatedMicroUsd)}
              {row.cost.estimatedMicroUsd > 0 ? (
                <span className="ml-1 text-xs text-muted-foreground">{t('estimated')}</span>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
