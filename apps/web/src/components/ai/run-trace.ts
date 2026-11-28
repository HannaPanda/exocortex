import { type AiConversationMessage } from '@exocortex/contracts';

import { type ToolActivityEntry } from './use-ai-run-tracker';

/**
 * What a run did, in the order it did it (issue #195): the model's thinking
 * per turn and the tool calls between the turns.
 *
 * Built only from what actually arrived: `ai.run.reasoning` for the thinking,
 * `ai.run.tool_call` and the retry phase for the rest. Nothing is generated to
 * fill a gap, and a run that produced neither has no trace at all.
 */
export type RunTraceStep =
  | { kind: 'reasoning'; key: string; turn: number; text: string }
  | { kind: 'tool'; key: string; entry: ToolActivityEntry };

/** The trace of a run that has ended, kept until the next one starts. */
export interface FinishedRunTrace {
  runId: string;
  steps: readonly RunTraceStep[];
}

/** Thinking of the same turn continues the open step; a new turn opens a new one. */
export function appendReasoning(
  steps: readonly RunTraceStep[],
  turn: number,
  delta: string,
): RunTraceStep[] {
  const last = steps[steps.length - 1];
  if (last?.kind === 'reasoning' && last.turn === turn) {
    return [...steps.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [
    ...steps,
    { kind: 'reasoning', key: `reasoning:${String(steps.length)}`, turn, text: delta },
  ];
}

/**
 * A tool call's outcome replaces the line that announced it, so one call is
 * one line that changes its state instead of two lines that say the same
 * thing twice. Matched to the oldest announcement of the same tool in the same
 * iteration that is still open, which keeps two parallel calls of one tool
 * apart in the order they were made.
 */
export function appendToolEvent(
  steps: readonly RunTraceStep[],
  iteration: number,
  event: Omit<ToolActivityEntry, 'key'>,
): RunTraceStep[] {
  if (event.status !== 'started' && event.status !== 'retried') {
    const index = steps.findIndex(
      (step) =>
        step.kind === 'tool' &&
        step.entry.status === 'started' &&
        step.entry.toolName === event.toolName &&
        step.key.startsWith(`tool:${String(iteration)}:`),
    );
    const announced = steps[index];
    if (announced?.kind === 'tool') {
      const next = [...steps];
      next[index] = {
        ...announced,
        entry: {
          ...announced.entry,
          status: event.status,
          target: event.target ?? announced.entry.target,
          subject: event.subject ?? announced.entry.subject,
        },
      };
      return next;
    }
  }
  const key = `tool:${String(iteration)}:${String(steps.length)}`;
  return [...steps, { kind: 'tool', key, entry: { ...event, key } }];
}

export function toolEntries(steps: readonly RunTraceStep[]): ToolActivityEntry[] {
  return steps.flatMap((step) => (step.kind === 'tool' ? [step.entry] : []));
}

export function hasReasoning(steps: readonly RunTraceStep[]): boolean {
  return steps.some((step) => step.kind === 'reasoning');
}

/**
 * A run's stored tool results beside the trace lines that announced them
 * (issue #273), so a call is one line whose result unfolds under it instead
 * of a line in the trace and a second, separate toggle in the transcript.
 *
 * A line takes the oldest result of the same tool not yet taken, which is
 * the order the worker stores them in. A result no line claims (the trace is
 * gone after a reload, or the line was never announced) stays in `rest` and
 * is shown on its own; a line without a result (still running, or a retry)
 * simply has none.
 */
export interface MatchedToolResults {
  byStep: ReadonlyMap<string, AiConversationMessage>;
  rest: readonly AiConversationMessage[];
}

export function matchToolResults(
  steps: readonly RunTraceStep[],
  results: readonly AiConversationMessage[],
): MatchedToolResults {
  const byStep = new Map<string, AiConversationMessage>();
  const taken = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'tool' || step.entry.status === 'retried') continue;
    const result = results.find(
      (candidate) => !taken.has(candidate.id) && candidate.toolName === step.entry.toolName,
    );
    if (result === undefined) continue;
    taken.add(result.id);
    byStep.set(step.key, result);
  }
  return { byStep, rest: results.filter((result) => !taken.has(result.id)) };
}

/**
 * The stored tool results of each run, in transcript order (issue #273):
 * they belong under the run's one folded section rather than between the
 * parts of its answer. A result without a run (older rows) is left out and
 * keeps its place in the transcript.
 */
export function toolResultsByRun(
  messages: readonly AiConversationMessage[],
): ReadonlyMap<string, readonly AiConversationMessage[]> {
  const byRun = new Map<string, AiConversationMessage[]>();
  for (const message of messages) {
    if (message.role !== 'tool' || message.runId === null) continue;
    const list = byRun.get(message.runId);
    if (list === undefined) byRun.set(message.runId, [message]);
    else list.push(message);
  }
  return byRun;
}

/**
 * How many tool calls the section stands for: the trace's lines while it
 * has them, the stored results once it does not, whichever knows more.
 */
export function toolCallCount(
  steps: readonly RunTraceStep[],
  results: readonly AiConversationMessage[],
): number {
  const lines = toolEntries(steps).filter((entry) => entry.status !== 'retried').length;
  return Math.max(lines, results.length);
}
