'use client';

import { useTranslations } from 'next-intl';

import { type AiUsageSideRow } from '@exocortex/contracts';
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

/** The model calls no run accounts for: search, decisions, pictures, memory (issue #462). */
export function UsageBeside({ rows }: { rows: readonly AiUsageSideRow[] }) {
  const t = useTranslations('admin.usage.beside');
  const format = useFormatter();
  const total = rows.reduce((sum, row) => sum + row.costMicroUsd, 0);
  return (
    <Table narrow="list" data-testid="usage-beside">
      <TableCaption>{t('caption', { cost: formatMicroUsd(format, total) })}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('purposeColumn')}</TableHead>
          <TableHead className="text-right">{t('calls')}</TableHead>
          <TableHead className="text-right">{t('tokens')}</TableHead>
          <TableHead className="text-right">{t('cost')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={`${row.purpose}:${row.model}`}>
            <TableCell cell="title">
              <div className="font-medium">{t(`purpose.${row.purpose}`)}</div>
              <div className="text-xs text-muted-foreground">{row.model}</div>
            </TableCell>
            <TableCell label={t('calls')} className="text-right tabular-nums">
              {format.number(row.calls)}
            </TableCell>
            <TableCell label={t('tokens')} className="text-right tabular-nums">
              {format.number(row.inputTokens)} / {format.number(row.outputTokens)}
            </TableCell>
            <TableCell label={t('cost')} className="text-right tabular-nums">
              {formatMicroUsd(format, row.costMicroUsd)}
              {row.unpricedCalls > 0 ? (
                <div className="text-xs text-muted-foreground">
                  {t('unpriced', { count: row.unpricedCalls })}
                </div>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
