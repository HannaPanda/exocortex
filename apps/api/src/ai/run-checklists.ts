import { aiChecklistInputSchema, type AiRunChecklist } from '@exocortex/contracts';

/**
 * Each run's checklist, read out of the transcript (issue #275, ADR-104).
 *
 * The built-in AI writes its plan with `exo_chat_checklist`, and the worker
 * keeps every assistant turn's tool calls verbatim in the provider's wire
 * shape. The newest call of a run whose arguments parse is that run's list;
 * a call that does not parse is skipped rather than shown half, the way the
 * tool refused it. Nothing else stores a checklist.
 */

export const CHECKLIST_TOOL = 'exo_chat_checklist';

interface StoredMessage {
  role: string;
  runId: string | null;
  toolCalls: unknown;
}

function checklistArguments(toolCalls: unknown): string[] {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.flatMap((call: unknown) => {
    if (call === null || typeof call !== 'object' || !('function' in call)) return [];
    const fn = (call as { function: unknown }).function;
    if (fn === null || typeof fn !== 'object') return [];
    const { name, arguments: args } = fn as { name?: unknown; arguments?: unknown };
    return name === CHECKLIST_TOOL && typeof args === 'string' ? [args] : [];
  });
}

function parse(args: string): AiRunChecklist['steps'] | null {
  let json: unknown;
  try {
    json = JSON.parse(args);
  } catch {
    // A call the provider sent broken was refused by the tool too.
    return null;
  }
  const parsed = aiChecklistInputSchema.safeParse(json);
  return parsed.success ? parsed.data.steps : null;
}

/** Messages in transcript order; one entry per run that wrote a list, in the same order. */
export function runChecklists(messages: readonly StoredMessage[]): AiRunChecklist[] {
  const byRun = new Map<string, AiRunChecklist['steps']>();
  for (const message of messages) {
    if (message.role !== 'ASSISTANT' || message.runId === null) continue;
    for (const args of checklistArguments(message.toolCalls)) {
      const steps = parse(args);
      if (steps !== null) byRun.set(message.runId, steps);
    }
  }
  return [...byRun].map(([runId, steps]) => ({ runId, steps }));
}
