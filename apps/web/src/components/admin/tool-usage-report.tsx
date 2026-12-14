'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  TOOL_USAGE_SURFACES,
  type ToolUsageResponse,
  type ToolUsageSurface,
  type ToolUsageTool,
} from '@exocortex/contracts';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Readout,
  SectionRule,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { useAdminToolUsage } from '@/lib/api/admin-queries';
import { useFormatter } from '@/lib/formatter';

type Formatter = ReturnType<typeof useFormatter>;

const RANGES = [
  { days: 7, labelKey: 'week' },
  { days: 30, labelKey: 'month' },
  { days: 90, labelKey: 'quarter' },
  { days: 365, labelKey: 'year' },
] as const;

/** The surfaces as message keys: a hyphen cannot stand in one. */
const SURFACE_KEY = { ai: 'ai', 'mcp-http': 'mcpHttp', 'mcp-stdio': 'mcpStdio' } as const;

/** One row of toggle buttons; the pressed one is the current choice. */
function Choice<T extends string | number | boolean | null>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
      {options.map((option) => (
        <Button
          key={String(option.value)}
          variant={option.value === value ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

function LastCalled({ tool, format }: { tool: ToolUsageTool; format: Formatter }) {
  const t = useTranslations('admin.toolUsage');
  if (tool.lastCalledAt === null) {
    return <span className="text-muted-foreground">{t('neverCounted')}</span>;
  }
  return (
    <>{format.dateTime(new Date(tool.lastCalledAt), { dateStyle: 'short', timeStyle: 'short' })}</>
  );
}

/** "Fehler 2 · abgelehnt 1", or nothing when every call went through. */
function Outcomes({ tool, format }: { tool: ToolUsageTool; format: Formatter }) {
  const t = useTranslations('admin.toolUsage');
  const parts = [
    tool.outcomes.error > 0 ? t('errors', { count: tool.outcomes.error }) : null,
    tool.outcomes.refused > 0 ? t('refusals', { count: tool.outcomes.refused }) : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return <span className="text-muted-foreground">{t('allOk')}</span>;
  return (
    <span>
      {parts.join(' · ')}
      <span className="sr-only">{t('ofCalls', { count: format.number(tool.calls.total) })}</span>
    </span>
  );
}

function UsedTable({ usage }: { usage: ToolUsageResponse }) {
  const t = useTranslations('admin.toolUsage');
  const format = useFormatter();
  const surfaces: readonly ToolUsageSurface[] =
    usage.surface === null ? TOOL_USAGE_SURFACES : [usage.surface];
  return (
    <Table narrow="list">
      <TableCaption>{t('caption')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('tool')}</TableHead>
          {surfaces.map((surface) => (
            <TableHead key={surface} className="text-right">
              {t(`surfaces.${SURFACE_KEY[surface]}`)}
            </TableHead>
          ))}
          {usage.surface === null ? (
            <TableHead className="text-right">{t('total')}</TableHead>
          ) : null}
          <TableHead className="text-right">{t('outcome')}</TableHead>
          <TableHead className="text-right">{t('lastCalled')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usage.tools.map((tool) => (
          <TableRow key={tool.tool} data-testid="tool-usage-row">
            <TableCell cell="title">
              <div className="font-mono text-xs break-all" translate="no">
                {tool.tool}
              </div>
              {tool.viaDispatcher > 0 || tool.offeredOn.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  {[
                    tool.viaDispatcher > 0
                      ? t('viaDispatcher', { count: tool.viaDispatcher })
                      : null,
                    tool.offeredOn.length === 0 ? t('notInCatalogue') : null,
                  ]
                    .filter((part): part is string => part !== null)
                    .join(' · ')}
                </div>
              ) : null}
            </TableCell>
            {surfaces.map((surface) => (
              <TableCell
                key={surface}
                label={t(`surfaces.${SURFACE_KEY[surface]}`)}
                className="text-right tabular-nums"
              >
                {tool.calls[surface] === 0 ? (
                  <span className="text-muted-foreground">0</span>
                ) : (
                  format.number(tool.calls[surface])
                )}
              </TableCell>
            ))}
            {usage.surface === null ? (
              <TableCell label={t('total')} className="text-right font-medium tabular-nums">
                {format.number(tool.calls.total)}
              </TableCell>
            ) : null}
            <TableCell label={t('outcome')} className="text-right text-xs">
              <Outcomes tool={tool} format={format} />
            </TableCell>
            <TableCell label={t('lastCalled')} className="text-right tabular-nums">
              <LastCalled tool={tool} format={format} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function UnusedTable({ usage }: { usage: ToolUsageResponse }) {
  const t = useTranslations('admin.toolUsage');
  const format = useFormatter();
  return (
    <Table narrow="list">
      <TableCaption>{t('unusedCaption')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('tool')}</TableHead>
          <TableHead>{t('offeredOn')}</TableHead>
          <TableHead className="text-right">{t('lastKnown')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usage.tools.map((tool) => (
          <TableRow key={tool.tool} data-testid="tool-usage-unused-row">
            <TableCell cell="title" className="font-mono text-xs break-all" translate="no">
              {tool.tool}
            </TableCell>
            <TableCell label={t('offeredOn')} className="text-xs text-muted-foreground">
              {tool.offeredOn.map((surface) => t(`offered.${surface}`)).join(', ')}
            </TableCell>
            <TableCell label={t('lastKnown')} className="text-right tabular-nums">
              <LastCalled tool={tool} format={format} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * The `/admin/werkzeuge` page body (issue #402, ADR-125): how often each tool
 * was called on the built-in AI, MCP over HTTP and MCP over stdio, and which
 * catalogue tools nobody called. Names and numbers only; the count holds no
 * person.
 */
export function ToolUsageReport() {
  const t = useTranslations('admin.toolUsage');
  const format = useFormatter();
  const [days, setDays] = React.useState<number>(30);
  const [surface, setSurface] = React.useState<ToolUsageSurface | null>(null);
  const [unused, setUnused] = React.useState(false);
  const query = useAdminToolUsage({ days, surface, unused });

  const controls = (
    <div className="flex flex-col gap-2">
      <Choice
        label={t('rangeLabel')}
        value={days}
        onChange={setDays}
        options={RANGES.map((range) => ({
          value: range.days,
          label: t(`ranges.${range.labelKey}`),
        }))}
      />
      <Choice<ToolUsageSurface | null>
        label={t('surfaceLabel')}
        value={surface}
        onChange={setSurface}
        options={[
          { value: null, label: t('surfaces.all') },
          ...TOOL_USAGE_SURFACES.map((value) => ({
            value,
            label: t(`surfaces.${SURFACE_KEY[value]}`),
          })),
        ]}
      />
      <Choice
        label={t('filterLabel')}
        value={unused}
        onChange={setUnused}
        options={[
          { value: false, label: t('filters.used') },
          { value: true, label: t('filters.unused') },
        ]}
      />
    </div>
  );

  if (query.isPending) {
    return (
      <div className="space-y-6">
        {controls}
        <LoadingState label={t('loading')} variant="skeleton" rows={4} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="space-y-6">
        {controls}
        <ErrorState title={t('loadFailed')} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const usage = query.data;
  const { calls, outcomes } = usage.totals;
  return (
    <div className="space-y-6">
      {controls}
      <section className="grid gap-x-8 gap-y-4 sm:grid-cols-3" aria-busy={query.isFetching}>
        <Readout
          label={t('calls')}
          value={format.number(calls.total)}
          tone="live"
          note={t('callsNote', {
            ai: format.number(calls.ai),
            http: format.number(calls['mcp-http']),
            stdio: format.number(calls['mcp-stdio']),
          })}
          data-testid="tool-usage-calls"
        />
        <Readout
          label={t('failures')}
          value={format.number(outcomes.error + outcomes.refused)}
          note={t('failuresNote', {
            errors: format.number(outcomes.error),
            refusals: format.number(outcomes.refused),
          })}
        />
        <Readout
          label={t('unusedReadout')}
          value={t('unusedValue', {
            unused: format.number(usage.unusedCount),
            catalogue: format.number(usage.catalogueCount),
          })}
          note={
            usage.countedSince === null
              ? t('nothingCounted')
              : t('countedSince', {
                  date: format.dateTime(new Date(`${usage.countedSince}T00:00:00Z`), {
                    dateStyle: 'medium',
                  }),
                })
          }
          data-testid="tool-usage-unused"
        />
      </section>
      <p className="max-w-measure text-sm text-muted-foreground">{t('explanation')}</p>

      <section className="space-y-2">
        <SectionRule>{unused ? t('unusedTitle') : t('usedTitle')}</SectionRule>
        {usage.tools.length === 0 ? (
          unused ? (
            <EmptyState title={t('allUsedTitle')} description={t('allUsedDescription')} />
          ) : (
            <EmptyState title={t('noCallsTitle')} description={t('noCallsDescription')} />
          )
        ) : unused ? (
          <UnusedTable usage={usage} />
        ) : (
          <UsedTable usage={usage} />
        )}
      </section>
    </div>
  );
}
