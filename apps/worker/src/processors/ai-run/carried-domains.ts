import {
  aiRunToolCallEventDataSchema,
  parseExternalMcpFunctionName,
  TOOL_DOMAINS,
  type ToolDomain,
} from '@exocortex/contracts';
import { type AiRun, type PrismaClient } from '@exocortex/database';
import { ALWAYS_OFFERED_DOMAINS, findTool } from '@exocortex/mcp-tools';

/**
 * How many earlier runs of the conversation hand their domains on. The same
 * window as the words the selection reads (`taskTextFor`): a conversation
 * that moved on should stop carrying what it no longer does.
 */
export const CARRIED_RUNS = 3;

/** A call that never reached its tool says nothing about what the task needed. */
const CARRYING_STATUSES = new Set(['succeeded', 'failed']);

/**
 * The domains the last runs of this conversation actually used or opened
 * (issue #206), and the external tools they called (issue #429).
 *
 * An `exo_toolbox` opening used to last one run. The next message of the same
 * conversation was offered only what its own words named, so "und die anderen
 * auch" after an archive was offered no archive tool: on 2026-10-23 one run
 * opened `lifecycle` and archived, and the three after it renamed a page
 * fifteen times instead. So what a run reached for is carried forward,
 * whoever chooses the rest of the offer.
 *
 * Read from the run timeline rather than from `ai_run.toolDomains`, which
 * also holds everything a run was merely offered: carrying that forward would
 * make every guess permanent.
 */
export async function carriedToolUse(prisma: PrismaClient, run: AiRun): Promise<CarriedToolUse> {
  if (run.conversationId === null) return { domains: [], externalTools: [] };
  const earlier = await prisma.aiRun.findMany({
    where: {
      conversationId: run.conversationId,
      id: { not: run.id },
      createdAt: { lt: run.createdAt },
    },
    orderBy: { createdAt: 'desc' },
    take: CARRIED_RUNS,
    select: { id: true },
  });
  if (earlier.length === 0) return { domains: [], externalTools: [] };
  const events = await prisma.aiRunEvent.findMany({
    where: { runId: { in: earlier.map((entry) => entry.id) }, kind: 'tool_call' },
    select: { data: true },
  });
  const data = events.map((event) => event.data);
  return { domains: domainsFromToolCalls(data), externalTools: externalToolsFromToolCalls(data) };
}

/** What the last runs of a conversation hand on to the next one. */
export interface CarriedToolUse {
  /** The domains they used or opened, without the ones every run has. */
  domains: ToolDomain[];
  /** The external tools they called, by function name (issue #429). */
  externalTools: string[];
}

/**
 * The external tools a list of recorded tool calls reached (issue #429), by
 * function name, sorted so two runs of the same history compare equal.
 *
 * The tools, not the server: the next message of a conversation that logged
 * a meal needs the meal tools again, and carrying the whole server brought
 * its 64 definitions into every turn of every later run.
 */
export function externalToolsFromToolCalls(data: readonly unknown[]): string[] {
  const called = new Set<string>();
  for (const entry of data) {
    const parsed = aiRunToolCallEventDataSchema.safeParse(entry);
    if (!parsed.success || !CARRYING_STATUSES.has(parsed.data.status)) continue;
    if (parseExternalMcpFunctionName(parsed.data.toolName) !== null) {
      called.add(parsed.data.toolName);
    }
  }
  return [...called].sort();
}

/** The domains a list of recorded tool calls reached, without the ones every run has. */
export function domainsFromToolCalls(data: readonly unknown[]): ToolDomain[] {
  const reached = new Set<ToolDomain>();
  for (const entry of data) {
    const parsed = aiRunToolCallEventDataSchema.safeParse(entry);
    if (!parsed.success) continue;
    if (parsed.data.openedDomain !== undefined) reached.add(parsed.data.openedDomain);
    if (!CARRYING_STATUSES.has(parsed.data.status)) continue;
    // An external tool used is carried too (issue #393, ADR-124): the next
    // message of the conversation is likely about the same server.
    if (parseExternalMcpFunctionName(parsed.data.toolName) !== null) reached.add('external');
    const domain = findTool(parsed.data.toolName)?.domain;
    if (domain !== undefined) reached.add(domain);
  }
  return TOOL_DOMAINS.filter(
    (domain) => reached.has(domain) && !ALWAYS_OFFERED_DOMAINS.includes(domain),
  );
}
