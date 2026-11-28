'use client';

import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
  ShieldMinusIcon,
  XIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AiConversationMessage } from '@exocortex/contracts';
import { cn, sectionLabelClassName } from '@exocortex/ui';

import { ChatMessage, ToolResultContent } from './chat-message';
import { toolActivityLine, usePageTitle, useRunLabels } from './run-labels';
import { hasReasoning, matchToolResults, type RunTraceStep, toolCallCount } from './run-trace';
import { type ToolActivityEntry } from './use-ai-run-tracker';

export interface RunTraceViewProps {
  /** What arrived live: thinking and tool calls. Empty after a reload. */
  steps: readonly RunTraceStep[];
  /** The run is still going: the line says so, and an open trace follows the newest step. */
  live: boolean;
  /**
   * The run's stored tool results (issue #273). Each unfolds under the line
   * of its call; those no line claims stand on their own at the end.
   */
  results?: readonly AiConversationMessage[];
  /** Open from the start; only the canonical example on `/design-system` asks for it. */
  defaultOpen?: boolean;
}

const STATUS_ICON: Record<ToolActivityEntry['status'], typeof CheckIcon> = {
  started: LoaderCircleIcon,
  succeeded: CheckIcon,
  failed: XIcon,
  refused: ShieldMinusIcon,
  retried: RotateCcwIcon,
};

const NO_RESULTS: readonly AiConversationMessage[] = [];

/**
 * Everything a run did on the way to its answer, under one folded line
 * (issues #195 and #273): its thinking, when the provider streamed any, the
 * tool calls in order, and what each call answered. One section per run, so
 * the answer reads as one piece instead of being cut up by toggles; the
 * answer itself is never in here.
 *
 * Named after what it holds. "Gedankengang" only when real reasoning arrived,
 * "Aktivitäten" when there were tool calls and nothing else, and no section at
 * all for a run that did neither, so the heading never promises thinking a
 * model did not show (ADR-087). Folded by default, also while the run is
 * live: the line then turns a loader and says "läuft", and opening it shows
 * the thinking as it streams. Whatever the reader chose holds for this run.
 *
 * Out of the transcript's `aria-live` log on purpose: the thinking streams a
 * few words at a time, and a screen reader would otherwise read every one of
 * them aloud over the answer.
 */
export function RunTraceView({
  steps,
  live,
  results = NO_RESULTS,
  defaultOpen = false,
}: RunTraceViewProps) {
  const t = useTranslations('ai.trace');
  const bodyId = React.useId();
  const bodyRef = React.useRef<HTMLOListElement | null>(null);
  const followRef = React.useRef(true);
  const [open, setOpen] = React.useState(defaultOpen);

  const reasoned = hasReasoning(steps);
  const toolCount = toolCallCount(steps, results);
  const matched = React.useMemo(() => matchToolResults(steps, results), [steps, results]);
  const lastStep = steps[steps.length - 1];
  const textLength = lastStep?.kind === 'reasoning' ? lastStep.text.length : 0;

  // Follows the newest line while it streams, until the reader scrolls up to
  // read something earlier; scrolling back to the bottom resumes following.
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null || !live || !followRef.current) return;
    body.scrollTop = body.scrollHeight;
  }, [live, open, steps.length, textLength]);

  if (steps.length === 0 && results.length === 0) return null;

  const status = live
    ? toolCount > 0
      ? t('liveToolCount', { count: toolCount })
      : t('live')
    : toolCount > 0
      ? t('toolCount', { count: toolCount })
      : null;

  return (
    <section
      className="flex flex-col gap-1.5"
      data-testid="ai-run-trace"
      data-live={live ? 'true' : undefined}
      aria-live="off"
    >
      <button
        type="button"
        className={cn(
          'flex w-fit max-w-full items-center gap-2 rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          sectionLabelClassName,
        )}
        aria-expanded={open}
        aria-controls={bodyId}
        data-testid="ai-run-trace-toggle"
        onClick={() => setOpen(!open)}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn('size-3.5 transition-transform', open ? 'rotate-180' : undefined)}
        />
        {reasoned ? t('reasoningTitle') : t('activityTitle')}
        <span className="h-px w-6 shrink-0 bg-signal-line" aria-hidden />
        {status === null ? null : (
          <span className="flex items-center gap-1.5 tracking-normal whitespace-nowrap normal-case">
            {live ? (
              // The loader turns while the run works and stands still under
              // reduced motion; "läuft" beside it says the same in words.
              <LoaderCircleIcon
                aria-hidden
                className="size-3 shrink-0 text-primary motion-safe:animate-spin"
                data-testid="ai-run-trace-loader"
              />
            ) : null}
            <span>{status}</span>
          </span>
        )}
      </button>

      {open ? (
        <ol
          id={bodyId}
          ref={bodyRef}
          className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain"
          data-testid="ai-run-trace-steps"
          onScroll={(event) => {
            const body = event.currentTarget;
            followRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 16;
          }}
        >
          {steps.map((step) =>
            step.kind === 'reasoning' ? (
              <li
                key={step.key}
                className="relative pl-3 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground"
                data-testid="ai-run-trace-reasoning"
              >
                <span aria-hidden className="absolute inset-y-0.5 left-0.5 w-px bg-signal-line" />
                {step.text.trim()}
              </li>
            ) : (
              <ToolStep key={step.key} entry={step.entry} result={matched.byStep.get(step.key)} />
            ),
          )}
          {matched.rest.map((result) => (
            <li key={result.id}>
              <ChatMessage message={result} />
            </li>
          ))}
          {reasoned && !live ? (
            <li className="text-micro text-muted-foreground">{t('notStored')}</li>
          ) : null}
        </ol>
      ) : null}
    </section>
  );
}

function ToolStep({
  entry,
  result,
}: {
  entry: ToolActivityEntry;
  result: AiConversationMessage | undefined;
}) {
  const runLabel = useRunLabels();
  const resultId = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const line = toolActivityLine(entry);
  // The page is named by its title where the reader may open it (#248).
  const documentId = line.target?.kind === 'document' ? line.target.id : null;
  const title = usePageTitle(documentId);
  const label = runLabel(line, (id) => (id === documentId ? title : null));
  const Icon = STATUS_ICON[entry.status];
  const icon = (
    <Icon
      aria-hidden
      className={cn(
        'mt-0.5 size-3 shrink-0',
        entry.status === 'started' ? 'motion-safe:animate-spin' : undefined,
      )}
    />
  );
  return (
    <li
      className={cn(
        'flex flex-col text-xs',
        entry.status === 'failed' ? 'text-destructive-text' : 'text-muted-foreground',
      )}
      data-testid="ai-run-trace-tool"
      data-status={entry.status}
    >
      {result === undefined ? (
        <span className="flex items-start gap-1.5">
          {icon}
          <span className="min-w-0 break-words">{label}</span>
        </span>
      ) : (
        // The line is its own toggle: what the call answered unfolds under it,
        // the way the separate "Werkzeugergebnis" toggle used to (#273).
        <button
          type="button"
          className="flex items-start gap-1.5 rounded-sm text-left transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-expanded={expanded}
          aria-controls={resultId}
          data-testid="ai-run-trace-tool-toggle"
          onClick={() => setExpanded((current) => !current)}
        >
          {icon}
          <span className="min-w-0 break-words">{label}</span>
          {expanded ? (
            <ChevronDownIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
          ) : (
            <ChevronRightIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
          )}
        </button>
      )}
      {result !== undefined && expanded ? (
        <ToolResultContent id={resultId} content={result.content} />
      ) : null}
    </li>
  );
}
