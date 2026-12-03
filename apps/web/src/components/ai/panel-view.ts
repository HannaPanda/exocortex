import {
  type AiConversation,
  type AiConversationMessage,
  type AiRun,
  type ChatCommandName,
  isAiRunTerminalStatus,
} from '@exocortex/contracts';

import { type FinishedRunTrace, type RunTraceStep } from './run-trace';
import { pendingSegments, type StreamSegments } from './stream-segments';
import { type TranscriptTrace } from './transcript';

/**
 * What the AI panel shows, derived from its queries, the run in flight and the
 * page it stands on. Pure functions, split out of `ai-panel.tsx` (issue #97).
 */

/**
 * The assistant bubbles for a run whose text the transcript does not carry
 * yet, one per turn that wrote (issue #242), or none when nothing is in
 * flight and nothing is left over from one. While the run is live the last
 * one is the turn being written, empty until its first fragment arrives,
 * because that is where the cursor belongs.
 *
 * They carry no `runId`: the link to the run belongs to the stored answer,
 * which takes their place.
 */
export function buildStreamingMessages(input: {
  stream: StreamSegments;
  messages: readonly AiConversationMessage[];
  activeRunId: string | null;
  conversationId: string | null;
}): AiConversationMessage[] {
  const { stream, activeRunId } = input;
  if (stream.runId === null) return [];
  const live = activeRunId !== null && activeRunId === stream.runId;
  const stored = input.messages
    .filter(
      (message) =>
        message.role === 'assistant' &&
        message.runId === stream.runId &&
        message.content.trim().length > 0,
    )
    .map((message) => message.content);
  return pendingSegments(stream, stored, live).map(({ index, text }) => ({
    id: `streaming-${stream.runId ?? 'done'}-${String(index)}`,
    conversationId: input.conversationId ?? '',
    role: 'assistant',
    content: text,
    toolName: null,
    toolCallId: null,
    isSummary: false,
    superseded: false,
    runId: null,
    attachments: [],
    createdAt: new Date().toISOString(),
  }));
}

/**
 * The one trace the transcript shows (issue #195): the run in flight, or the
 * one that ended last. Live or over, it is the same element, so it folds where
 * it stands instead of being drawn anew (issue #242).
 */
export function resolveTranscriptTrace(input: {
  activeRunId: string | null;
  steps: readonly RunTraceStep[];
  finished: FinishedRunTrace | null;
}): TranscriptTrace | null {
  if (input.activeRunId !== null) {
    return { runId: input.activeRunId, steps: input.steps, live: true };
  }
  if (input.finished === null) return null;
  return { runId: input.finished.runId, steps: input.finished.steps, live: false };
}

/** The slash commands that answer with a list in Markdown (issue #300). */
const LISTING_COMMANDS: ReadonlySet<ChatCommandName> = new Set(['help', 'tools', 'rules']);

/**
 * Whether a command's answer is something to read and keeps a bubble in the
 * transcript, rendered as Markdown. Every other command confirms a changed
 * setting in one line, which belongs in the notice slot. Decided by the
 * command, not by the text: `/rules` with a single rule is one line long and
 * still a list (issue #300).
 */
export function commandAnswersWithList(command: ChatCommandName): boolean {
  return LISTING_COMMANDS.has(command);
}

/**
 * The bubble for a slash command that answered with something to read, such as
 * `/help`, `/tools` or `/rules`. It is not a stored message, so it carries a
 * local id and belongs to no run.
 */
export function buildCommandNotice(conversationId: string, content: string): AiConversationMessage {
  return {
    id: `command-${Date.now().toString(36)}`,
    conversationId,
    role: 'system',
    content,
    toolName: null,
    toolCallId: null,
    isSummary: false,
    superseded: false,
    runId: null,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
}

/**
 * What of the open page travels with the next message.
 *
 * Both parts are only trusted while they name the page the route is on: a
 * passage handed over from the editor would otherwise become an unlabelled
 * quote from somewhere else after navigating away, and a database view id left
 * over from the previous page would describe the wrong table.
 */
export function resolvePageHandover(input: {
  documentId: string | null;
  activeDatabaseView: { documentId: string; viewId: string } | null;
  handedOverSelection: { documentId: string; blockIds: string[]; text: string } | null;
}): {
  databaseViewId: string | null;
  selection: { blockIds: string[]; text: string } | null;
} {
  const { documentId, activeDatabaseView, handedOverSelection } = input;
  return {
    databaseViewId:
      activeDatabaseView?.documentId === documentId ? activeDatabaseView.viewId : null,
    selection: handedOverSelection?.documentId === documentId ? handedOverSelection : null,
  };
}

/**
 * Whether the chip row offers what is marked in the editor right now (#249).
 *
 * Only a passage of the page the route is on, for the same reason a handed-
 * over one is dropped elsewhere, and only while it is not already the one
 * waiting to be sent: an offer to add what is already there would read as
 * "this is not included yet".
 */
export function liveSelectionOffer(input: {
  documentId: string | null;
  live: { documentId: string; blockIds: string[]; text: string } | null;
  pending: { blockIds: string[]; text: string } | null;
}): { documentId: string; blockIds: string[]; text: string } | null {
  const { documentId, live, pending } = input;
  if (live === null || documentId === null || live.documentId !== documentId) return null;
  if (pending !== null && pending.text === live.text) return null;
  return live;
}

/**
 * What the transcript area is showing: a failure, a skeleton, the introduction,
 * or the conversation itself.
 *
 * A conversation that has not been opened yet is neither loading nor failed --
 * there is nothing to load -- which is why every state hangs off `open`.
 */
export function describeTranscript(input: {
  open: boolean;
  query: { pending: boolean; errored: boolean };
  messageCount: number;
  commandNotice: AiConversationMessage | null;
  streamingCount: number;
}): { loading: boolean; errored: boolean; showIntro: boolean } {
  const loading = input.open && input.query.pending;
  const errored = input.open && input.query.errored;
  const empty =
    input.messageCount === 0 && input.commandNotice === null && input.streamingCount === 0;
  return { loading, errored, showIntro: !loading && !errored && empty };
}

/**
 * Whether the context that starts at `from` opens with a summary of what came
 * before. The summary is written after the messages it keeps, not before them
 * (`apps/worker/src/compaction.ts`), so it is looked for in the whole stretch
 * that is still in the context rather than in the next message only: an
 * automatic compaction keeps its recent tail and puts the summary below it,
 * and the boundary used to read "Kontext geleert" there.
 */
export function summaryFollows(
  messages: readonly Pick<AiConversationMessage, 'superseded' | 'isSummary'>[],
  from: number,
): boolean {
  for (const message of messages.slice(from)) {
    if (message.superseded) return false;
    if (message.isSummary) return true;
  }
  return false;
}

/**
 * Whether the composer has to wait: a run is answering, or a compaction
 * somebody asked for is still holding the conversation (issue #287), during
 * which the API refuses a new message anyway.
 */
export function composerBusy(
  activeRunId: string | null,
  conversation: Pick<AiConversation, 'compactRequestedAt'> | null,
): boolean {
  return activeRunId !== null || (conversation?.compactRequestedAt ?? null) !== null;
}

/**
 * The run of this conversation the panel should follow although it did not
 * start it (issue #345): the one an answered chat question started, the one
 * another tab or the phone sent, the one still running when the page was
 * reloaded. Only the conversation's newest run, only while it is in flight,
 * never while the panel already follows one, and never the run this panel
 * just saw end, because the transcript read before that ending can still call
 * it running for a moment.
 */
export function runToFollow(input: {
  conversationId: string | null;
  activeRunId: string | null;
  lastRun: Pick<AiRun, 'id' | 'status' | 'conversationId' | 'createdAt' | 'startedAt'> | null;
  endedRunId: string | null;
}): { runId: string; startedAtMs: number } | null {
  const { lastRun } = input;
  if (input.activeRunId !== null || lastRun === null) return null;
  if (input.conversationId === null || lastRun.conversationId !== input.conversationId) return null;
  if (lastRun.id === input.endedRunId || isAiRunTerminalStatus(lastRun.status)) return null;
  // Its clock runs from the run's own start, not from when this panel joined.
  return { runId: lastRun.id, startedAtMs: Date.parse(lastRun.startedAt ?? lastRun.createdAt) };
}
