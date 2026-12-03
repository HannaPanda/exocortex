'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AiConversationMessage,
  type AiRunChecklist,
  type AiRunPictures,
  type AiRunWrittenPages,
} from '@exocortex/contracts';

import { ChatMessage } from './chat-message';
import { summaryFollows } from './panel-view';
import { RunChangesLine } from './run-changes-line';
import { RunChecklist } from './run-checklist';
import { RunPictures } from './run-pictures';
import { type RunTraceStep, toolResultsByRun } from './run-trace';
import { RunTraceView } from './run-trace-view';

/** A run's thinking and tool calls (issue #195), live or folded after it ended. */
export interface TranscriptTrace {
  runId: string;
  steps: readonly RunTraceStep[];
  live: boolean;
}

export interface TranscriptProps {
  messages: readonly AiConversationMessage[];
  /**
   * The run this tab watched last, or is watching now. Never stored, so only
   * ever that one run.
   */
  trace?: TranscriptTrace | null;
  /** Keyed elements that follow the stored messages: notices, open questions. */
  after?: readonly React.ReactElement[];
  /** The run's turns the transcript does not carry yet (issue #242). */
  streaming?: readonly AiConversationMessage[];
  /** Whether the last of `streaming` is still being written. */
  streamingLive?: boolean;
  /**
   * The pages each run wrote (issue #248): a line under the run's last
   * message names them and offers the way back.
   */
  runWrites?: readonly AiRunWrittenPages[];
  /** The run still writing, whose line offers no undo yet. */
  activeRunId?: string | null;
  /** For the undo, which reloads this conversation afterwards. */
  conversationId?: string | null;
  /**
   * Each run's plan as it last stood (issue #275): open under the run's
   * folded section, above its answer.
   */
  checklists?: readonly AiRunChecklist[];
  /**
   * The pictures each run drew (issue #350): under its checklist, above its
   * answer, never folded, because they are what the run was asked for.
   */
  pictures?: readonly AiRunPictures[];
}

/**
 * The conversation, with its context boundaries drawn where they really are.
 *
 * A message that has dropped out of the context carries `superseded`. The
 * place where that flag stops being set *is* the cut, so the marker is derived
 * from the persisted transcript instead of being collected in local state
 * (issue #25): it cannot sit in the wrong place, it cannot stack up over
 * repeated calls, and it survives a reload -- unlike the client-side notice
 * that used to stand in for it.
 *
 * Two things cut the context and they read differently. `/clear` empties it
 * outright; the automatic compaction replaces the older messages with a
 * summary, which is how it is told apart here: the first message below such a
 * boundary is that summary.
 *
 * Everything is one keyed list (issue #242). Each run gets one folded
 * section (issue #273) holding what it did on the way: the live trace for the
 * run this tab watched, and the stored tool results of every run, which used
 * to stand as separate toggles between the parts of the answer. The section
 * stands once, above the run's first stored answer, or after everything
 * stored while the run has none yet; being a sibling of the messages, it
 * keeps its state (folded, scrolled) when it moves there and when the run
 * ends. The answer's own text is never folded into it. A turn still arriving
 * comes last and gives way to the stored message that says the same.
 *
 * A run that wrote a checklist (issue #275) shows it right under its section
 * and above its text, never folded: it is the outline of the answer, not a
 * step on the way to it.
 */
export function Transcript({
  messages,
  trace = null,
  after = [],
  streaming = [],
  streamingLive = false,
  runWrites = [],
  activeRunId = null,
  conversationId = null,
  checklists = [],
  pictures = [],
}: TranscriptProps) {
  const items: React.ReactElement[] = [];
  const checklistByRun = new Map(checklists.map((list) => [list.runId, list]));
  const picturesByRun = new Map(pictures.map((run) => [run.runId, run]));
  const writesByRun = new Map(runWrites.map((writes) => [writes.runId, writes]));
  const resultsByRun = toolResultsByRun(messages);
  const sectionFor = (runId: string): React.ReactElement[] => {
    const watched = trace !== null && trace.runId === runId ? trace : null;
    const checklist = checklistByRun.get(runId);
    const section = (
      <RunTraceView
        key={`trace:${runId}`}
        steps={watched?.steps ?? []}
        live={watched?.live ?? false}
        results={resultsByRun.get(runId)}
      />
    );
    const drawn = picturesByRun.get(runId);
    return [
      section,
      ...(checklist === undefined
        ? []
        : [<RunChecklist key={`checklist:${runId}`} checklist={checklist} />]),
      ...(drawn === undefined ? [] : [<RunPictures key={`pictures:${runId}`} run={drawn} />]),
    ];
  };
  const placed = new Set<string>();

  messages.forEach((message, index) => {
    const next = messages[index + 1] ?? null;
    // A trailing `/clear` has nothing below it yet; the boundary belongs at
    // the end of the transcript, and the next message arrives underneath it.
    const boundary = message.superseded && (next === null || !next.superseded);

    if (message.runId !== null && message.role !== 'user' && !placed.has(message.runId)) {
      items.push(...sectionFor(message.runId));
      placed.add(message.runId);
    }
    // A run's tool result lives in its section; an older one without a run
    // keeps its own toggle here.
    if (message.role !== 'tool' || message.runId === null) {
      items.push(<ChatMessage key={message.id} message={message} />);
    }
    const writes = message.runId === null ? undefined : writesByRun.get(message.runId);
    if (writes !== undefined && next?.runId !== message.runId) {
      items.push(
        <RunChangesLine
          key={`changes:${writes.runId}`}
          writes={writes}
          running={writes.runId === activeRunId}
          conversationId={conversationId}
        />,
      );
    }
    if (boundary) {
      items.push(
        <ContextBoundary
          key={`boundary:${message.id}`}
          summarized={summaryFollows(messages, index + 1)}
        />,
      );
    }
  });

  items.push(...after);
  if (trace !== null && !placed.has(trace.runId)) items.push(...sectionFor(trace.runId));
  streaming.forEach((message, index) => {
    items.push(
      <ChatMessage
        key={message.id}
        message={message}
        streaming={streamingLive && index === streaming.length - 1}
      />,
    );
  });

  return <>{items}</>;
}

function ContextBoundary({ summarized }: { summarized: boolean }) {
  const t = useTranslations('ai.transcript');
  return (
    <div
      className="flex items-center gap-2 py-1 text-xs text-muted-foreground"
      data-testid="ai-context-boundary"
    >
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span>{summarized ? t('boundarySummarized') : t('boundaryCleared')}</span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  );
}
