'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AiRunInspection, type AiRunTimelineEntry } from '@exocortex/contracts';
import { cn, SectionRule } from '@exocortex/ui';

import { type RunFormat } from './run-inspector-format';
import { runInspectorHref } from './run-links';

type Entry<K extends AiRunTimelineEntry['kind']> = Extract<AiRunTimelineEntry, { kind: K }>;
type Translate = ReturnType<typeof useTranslations<'runInspector.timeline'>>;

/** What one row says: its line, the facts after it, where it leads, and whether it is bad news. */
interface EntryLine {
  label: React.ReactNode;
  facts: string[];
  /** A longer explanation under the facts, line by line (a refused write, issue #428). */
  detail?: string;
  tone: 'default' | 'muted' | 'problem';
}

/**
 * Time to the first fragment and writing speed after it (issue #187): the two
 * numbers that tell a slow provider apart from a long answer.
 */
function turnSpeed(entry: Entry<'turn'>, t: Translate, format: RunFormat): string[] {
  const firstTokenMs = entry.firstTokenMs ?? null;
  if (firstTokenMs === null) return [];
  const facts = [t('turnFirstToken', { duration: format.duration(firstTokenMs) })];
  const writingMs = entry.durationMs === null ? 0 : entry.durationMs - firstTokenMs;
  if (entry.outputTokens !== null && entry.outputTokens > 0 && writingMs > 0) {
    const perSecond = Math.round(entry.outputTokens / (writingMs / 1000));
    facts.push(t('turnSpeed', { tokens: format.count(perSecond) }));
  }
  return facts;
}

/**
 * The turn's token figures as the provider reported them (issue #392): the
 * cached part of the input, the thinking inside the output and what it wrote
 * into its cache, each only when it was reported and more than nothing.
 */
function turnTokens(entry: Entry<'turn'>, t: Translate, format: RunFormat): string[] {
  if (entry.inputTokens === null || entry.outputTokens === null) return [];
  const cached = entry.cachedInputTokens ?? 0;
  const reasoning = entry.reasoningTokens ?? null;
  const cacheWrite = entry.cacheWriteTokens ?? 0;
  return [
    t('turnTokens', {
      input: format.count(entry.inputTokens),
      output: format.count(entry.outputTokens),
    }),
    ...(cached > 0 ? [t('turnCached', { cached: format.count(cached) })] : []),
    ...(reasoning === null || reasoning === 0
      ? []
      : [t('turnReasoningTokens', { reasoning: format.count(reasoning) })]),
    ...(cacheWrite > 0 ? [t('turnCacheWrite', { tokens: format.count(cacheWrite) })] : []),
  ];
}

function turnLine(entry: Entry<'turn'>, t: Translate, format: RunFormat): EntryLine {
  const tokens = turnTokens(entry, t, format);
  // Which eXocortex provider answered is only worth a word when it is not the
  // usual one: a subscription, or the OpenRouter it fell back to (issue #187).
  const provider =
    entry.provider === null || entry.provider === undefined || entry.provider === 'openrouter'
      ? []
      : [t('turnProvider', { provider: entry.provider })];
  return {
    label: t('turn', { index: entry.index, model: entry.model }),
    facts: [
      ...provider,
      ...(entry.servedBy === null ? [] : [t('turnServedBy', { provider: entry.servedBy })]),
      ...tokens,
      ...turnSpeed(entry, t, format),
      ...(entry.costMicroUsd === null ? [] : [format.money(entry.costMicroUsd)]),
      ...(entry.reasoned ? [t('turnReasoned')] : []),
      ...(entry.toolCalls === 0 ? [] : [t('turnTools', { count: entry.toolCalls })]),
      // What this request carried (issue #393): the offer and what tool
      // answers had piled up by then, both sent again with every turn.
      ...(entry.prompt === undefined || entry.prompt.toolsOffered === 0
        ? []
        : [
            t('turnOffer', {
              tools: entry.prompt.toolsOffered,
              chars: format.count(entry.prompt.toolSchemaChars),
            }),
          ]),
      ...(entry.prompt === undefined || entry.prompt.toolResultChars === 0
        ? []
        : [t('turnToolResults', { chars: format.count(entry.prompt.toolResultChars) })]),
      ...(entry.failureCode === null ? [] : [t('turnFailed', { code: entry.failureCode })]),
    ],
    tone: entry.failureCode === null ? 'default' : 'problem',
  };
}

/** How the program of an `exo_code_execute` call ran (issue #209). */
function executionFacts(entry: Entry<'tool_call'>, t: Translate, format: RunFormat): string[] {
  if (entry.execution === undefined) return [];
  const { runtime, exitCode, stopped, durationMs } = entry.execution;
  return [
    t('toolExecution', {
      runtime,
      ending: stopped ?? 'exit',
      code: exitCode ?? '–',
      duration: format.duration(durationMs),
    }),
  ];
}

function toolLine(
  entry: Entry<'tool_call'>,
  t: Translate,
  format: RunFormat,
  workspaceId: string,
): EntryLine {
  const documentId = entry.target?.replace(/^(document|page):/, '') ?? null;
  const target =
    entry.targetTitle !== null && documentId !== null ? (
      <Link href={`/arbeitsbereich/${workspaceId}/seite/${documentId}`} className="hover:underline">
        {entry.targetTitle}
      </Link>
    ) : null;
  return {
    label: (
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <code className="font-mono text-meta">{t('toolCall', { tool: entry.toolName })}</code>
        {target === null ? null : <span className="text-muted-foreground">→ {target}</span>}
      </span>
    ),
    facts: [
      t(`toolStatus.${entry.status}`),
      ...(entry.status === 'undelivered' || entry.status === 'skipped'
        ? []
        : [t('toolResult', { chars: format.count(entry.resultChars) })]),
      ...(entry.resultTruncated ? [t('toolTruncated')] : []),
      ...(entry.untrustedOrigin === null ? [] : [t('toolUntrusted')]),
      ...(entry.ownScreenedSource === true ? [t('toolOwnScreened')] : []),
      ...(entry.repeated ? [t('toolRepeated')] : []),
      ...(entry.pausedRun ? [t('toolPaused')] : []),
      ...(entry.source === undefined ? [] : [t('toolSource', { index: entry.source.index })]),
      ...(entry.afterSources === undefined
        ? []
        : [t('toolAfterSources', { list: entry.afterSources.join(', ') })]),
      ...(entry.review === undefined ? [] : [t(`toolReview.${entry.review.verdict}`)]),
      ...executionFacts(entry, t, format),
      ...(entry.failureCode === null || entry.failureCode === undefined
        ? []
        : [t('toolFailureCode', { code: entry.failureCode })]),
    ],
    // Which text locked writing and what was left to do (issue #428),
    // rendered by the API in the reader's language.
    ...(entry.refusalText === undefined ? {} : { detail: entry.refusalText }),
    tone: entry.status === 'succeeded' ? 'default' : 'problem',
  };
}

function runLink(workspaceId: string, runId: string, label: string): React.ReactNode {
  return (
    <Link href={runInspectorHref(workspaceId, runId)} className="hover:underline">
      {label}
    </Link>
  );
}

/** Who chose the first tool offer (issue #206); a fallback is worth noticing, not alarming. */
function routingLine(entry: Entry<'tool_routing'>, t: Translate): EntryLine {
  const signal = entry.signals.length === 2 ? 'both' : (entry.signals[0] ?? null);
  return {
    label: t('toolRouting', { decider: entry.decider, domains: entry.domains.join(', ') }),
    facts: [
      ...(entry.fallbackReason === null
        ? []
        : [t('toolRoutingReason', { reason: entry.fallbackReason })]),
      ...(entry.carried.length === 0
        ? []
        : [t('toolRoutingCarried', { domains: entry.carried.join(', ') })]),
      ...(signal === null ? [] : [t('toolRoutingSignals', { signal })]),
    ],
    tone: entry.decider === 'fallback' ? 'problem' : 'muted',
  };
}

/**
 * Which connection paid (issue #406): the one the run started on, and every
 * one of the person's own that stepped in, with who refused and why. Named
 * only for its owner; everybody else reads scope and provider.
 */
function connectionLine(entry: Entry<'connection'>, t: Translate): EntryLine {
  const name = entry.label ?? entry.provider;
  if (entry.step === 'companion') {
    // What the run's companions ran on (issue #406, stage 4), or that nobody
    // could pay for them and they were left out.
    return {
      label:
        entry.leftOut === true
          ? t('connectionCompanionLeftOut')
          : t('connectionCompanion', { name, scope: entry.scope }),
      facts: [],
      tone: 'muted',
    };
  }
  if (entry.step === 'fallback') {
    return {
      label: t('connectionFallback', { name, scope: entry.scope }),
      facts: [
        t('connectionRefusedBy', {
          provider: entry.fromProvider ?? '',
          status: entry.status === null ? 'none' : String(entry.status),
        }),
        ...(entry.model === null ? [] : [t('connectionModel', { model: entry.model })]),
      ],
      tone: 'problem',
    };
  }
  return {
    label: t('connectionChosen', { name, scope: entry.scope }),
    facts: [
      t('connectionReason', { reason: entry.reason }),
      ...(entry.fallbacks === 0 ? [] : [t('connectionFallbacks', { count: entry.fallbacks })]),
      ...(entry.skipped === 0 ? [] : [t('connectionSkipped', { count: entry.skipped })]),
    ],
    tone: 'muted',
  };
}

function entryLine(
  entry: AiRunTimelineEntry,
  t: Translate,
  format: RunFormat,
  workspaceId: string,
): EntryLine {
  const plain = (label: React.ReactNode, facts: string[] = []): EntryLine => ({
    label,
    facts,
    tone: 'muted',
  });
  switch (entry.kind) {
    case 'created':
      return plain(t('created'));
    case 'started':
      return plain(t('started'));
    case 'context':
      return plain(
        t('context', {
          chars: format.count(entry.chars),
          tokens: format.count(entry.estimatedTokens),
        }),
      );
    case 'compaction':
      return plain(t('compaction', { count: entry.summarizedMessages }));
    case 'turn':
      return turnLine(entry, t, format);
    case 'tool_call':
      return toolLine(entry, t, format, workspaceId);
    case 'truncation_retry':
      return { ...plain(t('truncationRetry', { attempt: entry.attempt })), tone: 'problem' };
    case 'tool_routing':
      return routingLine(entry, t);
    case 'connection':
      return connectionLine(entry, t);
    case 'attention_raised':
      return {
        label: (
          <Link href="/wartet" className="hover:underline">
            {t('attentionRaised', { title: entry.title })}
          </Link>
        ),
        facts: entry.blocking ? [t('attentionBlocking')] : [],
        tone: 'default',
      };
    case 'attention_settled':
      return plain(t('attentionSettled'));
    case 'changeset':
      return {
        label: (
          <Link
            href={`/arbeitsbereich/${workspaceId}/vorschlaege/${entry.changesetId}`}
            className="hover:underline"
          >
            {t('changeset', { title: entry.title })}
          </Link>
        ),
        facts: [],
        tone: 'default',
      };
    case 'work_checkpoint':
      return plain(t('workCheckpoint'));
    case 'resumed_from':
      return plain(runLink(workspaceId, entry.runId, t('resumedFrom')));
    case 'resumed_as':
      return plain(runLink(workspaceId, entry.runId, t('resumedAs')));
    case 'finished':
      return {
        label: t('finished'),
        facts: entry.errorCode === null ? [] : [t('finishedError', { code: entry.errorCode })],
        tone: entry.errorCode === null ? 'default' : 'problem',
      };
  }
}

/** Every step of the run in order, with its offset from the start and how long it took. */
export function RunTimeline({
  inspection,
  format,
}: {
  inspection: AiRunInspection;
  format: RunFormat;
}) {
  const t = useTranslations('runInspector.timeline');
  const origin = inspection.run.createdAt;
  return (
    <section className="flex flex-col gap-3">
      <SectionRule trailing={format.count(inspection.timeline.length)}>{t('heading')}</SectionRule>
      <ol className="flex flex-col" data-testid="run-timeline">
        {inspection.timeline.map((entry, index) => {
          const line = entryLine(entry, t, format, inspection.run.workspaceId);
          return (
            <li
              key={`${entry.kind}-${String(index)}`}
              className="grid grid-cols-[4.5rem_1fr_auto] items-baseline gap-x-3 border-b border-border/60 py-1.5 text-sm last:border-b-0"
              data-kind={entry.kind}
            >
              <span className="exocortex-numeric text-meta text-muted-foreground">
                {format.offset(entry.at, origin)}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className={cn(
                    'min-w-0 break-words',
                    line.tone === 'muted' && 'text-muted-foreground',
                    line.tone === 'problem' && 'text-destructive-text',
                  )}
                >
                  {line.label}
                </span>
                {line.facts.length === 0 ? null : (
                  <span className="text-meta text-muted-foreground">{line.facts.join(' · ')}</span>
                )}
                {line.detail === undefined ? null : (
                  <span
                    className="whitespace-pre-line text-meta text-muted-foreground"
                    data-testid="run-timeline-refusal"
                  >
                    {line.detail}
                  </span>
                )}
              </span>
              <span className="exocortex-numeric text-meta text-muted-foreground">
                {entry.durationMs === null ? null : format.duration(entry.durationMs)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
