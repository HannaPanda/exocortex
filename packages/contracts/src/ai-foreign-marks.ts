import { z } from 'zod';

import { AUTONOMOUS_CREATE_TOOLS, AUTONOMOUS_WRITE_TOOLS } from './ai-autonomy';
import { type UntrustedOrigin, untrustedOriginSchema } from './ai-trust';

/**
 * Where a run's foreign text came from, and what a refused write can still
 * become (issue #428, addendum to ADR-030 and ADR-121).
 *
 * `decideMutation` only needs to know *that* a run has read foreign text. The
 * person needs to know *which* text, and what actually helps: a refusal that
 * names the wrong source, or promises a way out that does not exist ("answer
 * yes and I will enter it"), sends somebody round in circles while the lock
 * sits on the whole conversation. So every mark the run carries records its
 * source as facts, and the refusal carries those facts and the ways out that
 * exist for exactly this call, as a key and arguments (ADR-059): the run, the
 * run inspector and the person each render them in their own language.
 *
 * Facts only, never content (ADR-073): a tool's name, a call's number, a
 * message's time and kind. A file name or a server's own words are foreign
 * text themselves and never appear here.
 */

/** How many sources a refusal names; a run that read more says how many more. */
export const MAX_REFUSAL_SOURCES = 8;

/**
 * A tool name as a mark may carry it: the catalogue's names and the
 * `mcp_<key>__<tool>` names this deployment builds for external tools. A name
 * outside this alphabet is replaced, never quoted (`markToolName`).
 */
const markToolNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/);

/** The name a mark keeps for a tool: as it is when it is plain, `external` otherwise. */
export function markToolName(name: string): string {
  return markToolNameSchema.safeParse(name).success ? name : 'external';
}

/**
 * The parts of a run's prompt that can carry foreign text before its first
 * turn: the open page (a calendar mirror), pinned sources and linked pages
 * (a snippet out of somebody else's file), the open page's pictures and
 * files, the chat's own pictures and files. `prompt` is any other part.
 */
export const FOREIGN_CONTEXT_PARTS = [
  'open_page',
  'pinned_sources',
  'linked_pages',
  'page_images',
  'chat_images',
  'prompt',
] as const;
export const foreignContextPartSchema = z.enum(FOREIGN_CONTEXT_PARTS);
export type ForeignContextPart = z.infer<typeof foreignContextPartSchema>;

/** A prompt section's key as a part, `prompt` for every section without one of its own. */
export function foreignContextPart(sectionKey: string): ForeignContextPart {
  const parsed = foreignContextPartSchema.safeParse(sectionKey);
  return parsed.success ? parsed.data : 'prompt';
}

/**
 * The kind of earlier message of the conversation that carries foreign text:
 * a tool answer an earlier run fenced, a compaction summary that took such
 * answers in, or anything else stored with an origin.
 */
export const FOREIGN_MESSAGE_KINDS = ['tool_answer', 'summary', 'message'] as const;

const countSchema = z.number().int().positive();
const atSchema = z.string().min(1).max(40);

/**
 * One source of the mark, with how many times it marked the run.
 *
 * - `tool_call`: a call of this run, by its number in the run (1 is the
 *   first call) and its tool; `count` calls of that tool brought in that
 *   origin, the first of them is named.
 * - `context`: a part of this run's prompt, before its first turn.
 * - `conversation`: an earlier message of the conversation, still in the
 *   context: the first such message, its time and kind, and how many there
 *   are.
 * - `work_item`: the message a work item hands its run, which carries a
 *   report, result or working state written after foreign text (issue #397).
 */
export const foreignMarkSchema = z.discriminatedUnion('via', [
  z.object({
    via: z.literal('tool_call'),
    origin: untrustedOriginSchema,
    tool: markToolNameSchema,
    call: countSchema,
    count: countSchema,
  }),
  z.object({
    via: z.literal('context'),
    origin: untrustedOriginSchema,
    part: foreignContextPartSchema,
    count: countSchema,
  }),
  z.object({
    via: z.literal('conversation'),
    origin: untrustedOriginSchema,
    message: z.enum(FOREIGN_MESSAGE_KINDS),
    tool: markToolNameSchema.nullable(),
    at: atSchema,
    count: countSchema,
  }),
  z.object({
    via: z.literal('work_item'),
    origin: untrustedOriginSchema,
    at: atSchema,
    count: countSchema,
  }),
]);
export type ForeignMark = z.infer<typeof foreignMarkSchema>;
export type ForeignMarkVia = ForeignMark['via'];

/** A mark without its origin and count: what the place that read the text knows. */
export type ForeignMarkSource = ForeignMark extends infer M
  ? M extends ForeignMark
    ? Omit<M, 'origin' | 'count'>
    : never
  : never;

/**
 * Where a mark belongs: to this run (`run`), to the conversation's history
 * (`conversation`), or to the work item the run carries on (`work_item`).
 */
export type ForeignMarkScope = 'run' | 'conversation' | 'work_item';

export function foreignMarkScope(mark: ForeignMark): ForeignMarkScope {
  switch (mark.via) {
    case 'tool_call':
    case 'context':
      return 'run';
    case 'conversation':
      return 'conversation';
    case 'work_item':
      return 'work_item';
  }
}

/** Whether two marks name the same source, so the second only counts. */
function sameSource(a: ForeignMark, b: ForeignMark): boolean {
  if (a.via !== b.via || a.origin !== b.origin) return false;
  switch (a.via) {
    case 'tool_call':
      return b.via === 'tool_call' && a.tool === b.tool;
    case 'context':
      return b.via === 'context' && a.part === b.part;
    case 'conversation':
      return b.via === 'conversation' && a.message === b.message && a.tool === b.tool;
    case 'work_item':
      return true;
  }
}

/**
 * Adds one mark to a list, in place: a new source at the end, a source the
 * list already holds counted on its first entry, which keeps its call number
 * or time. The list is the run's, so its order is the order it was marked.
 */
export function addForeignMark(
  marks: ForeignMark[],
  origin: UntrustedOrigin,
  source: ForeignMarkSource,
): void {
  const mark = { ...source, origin, count: 1 } as ForeignMark;
  const existing = marks.findIndex((candidate) => sameSource(candidate, mark));
  if (existing === -1) {
    marks.push(mark);
    return;
  }
  const found = marks[existing]!;
  marks[existing] = { ...found, count: found.count + 1 };
}

/**
 * The ways a refused write can still reach its goal (issue #428). Each is
 * only named where it exists for the call at hand (`mutationWaysOut`):
 *
 * - `propose`: the call is a page write the proposing mode knows (ADR-070),
 *   and the run may reach `exo_changeset_propose`.
 * - `new_conversation`: every mark comes from the history of a person's own
 *   chat, so a new conversation starts without it.
 * - `approve_call`: the run may lay exactly this call before the person
 *   (issue #427, ADR-141): a person's own chat, or a work item whose
 *   requester the run acts for (issue #441), a tool no proposal can carry,
 *   arguments the loop could freeze. Their "Ausführen" on the card runs it
 *   once, as frozen; a typed "yes" is still nothing.
 * - `new_conversation`: every mark comes from the history of a person's own
 *   chat, so a new conversation starts without it.
 * - `do_it_yourself`: the person makes the change. Always there.
 *
 * "Answer yes and I will do it" is not a way out and never becomes one: the
 * next run of the same conversation carries the same mark.
 */
export const MUTATION_WAYS_OUT = [
  'propose',
  'approve_call',
  'new_conversation',
  'do_it_yourself',
] as const;
export const mutationWayOutSchema = z.enum(MUTATION_WAYS_OUT);
export type MutationWayOut = z.infer<typeof mutationWayOutSchema>;

/** The tool a proposal is made with (ADR-070); whether a run reaches it decides `propose`. */
export const PROPOSE_TOOL_NAME = 'exo_changeset_propose';

/** The page writes a proposal can carry, one change kind each (`changeFor` in the worker). */
const PROPOSABLE_TOOLS: readonly string[] = [...AUTONOMOUS_WRITE_TOOLS, ...AUTONOMOUS_CREATE_TOOLS];

export function isProposableWriteTool(name: string): boolean {
  return PROPOSABLE_TOOLS.includes(name);
}

export function mutationWaysOut(input: {
  /** The refused tool's name. */
  toolName: string;
  /** Whether the run may reach `exo_changeset_propose` at all (its profile, its switch). */
  proposalsReachable: boolean;
  /** Whether the run belongs to a person's own chat rather than to a work item. */
  chat: boolean;
  marks: readonly ForeignMark[];
  /**
   * Whether the loop froze this call so the run can lay it before the person
   * (issue #427): a person's own chat or a work item its requester's run
   * works on (issue #441), outside an eval replay, with arguments that parse.
   * Absent counts as no.
   */
  callPresentable?: boolean;
}): MutationWayOut[] {
  const ways: MutationWayOut[] = [];
  const proposable = isProposableWriteTool(input.toolName);
  if (input.proposalsReachable && proposable) ways.push('propose');
  // A page write the proposing mode knows keeps the proposal, which shows the
  // diff; an approval of a call shows only its values.
  if (input.callPresentable === true && !proposable) ways.push('approve_call');
  const fromHistoryOnly =
    input.marks.length > 0 &&
    input.marks.every((mark) => foreignMarkScope(mark) === 'conversation');
  if (input.chat && fromHistoryOnly) ways.push('new_conversation');
  ways.push('do_it_yourself');
  return ways;
}

/**
 * `untrusted_context` as key and arguments: the refused tool, the sources of
 * the mark (at most `MAX_REFUSAL_SOURCES`, `moreSources` beyond that) and
 * the ways out, in the order they are worth trying.
 */
export const untrustedRefusalArgsSchema = z.object({
  tool: markToolNameSchema,
  sources: z.array(foreignMarkSchema).max(MAX_REFUSAL_SOURCES),
  moreSources: z.number().int().nonnegative(),
  ways: z.array(mutationWayOutSchema).min(1),
  /** The refused call's number in its run, which `approve_call` points at (issue #427). */
  call: z.number().int().positive().optional(),
});
export type UntrustedRefusalArgs = z.infer<typeof untrustedRefusalArgsSchema>;

export const mutationRefusalDetailSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('untrustedContext'), args: untrustedRefusalArgsSchema }),
]);
export type MutationRefusalDetail = z.infer<typeof mutationRefusalDetailSchema>;

/**
 * The stored shape: open, like `errorDetailArgs`, so a timeline row written
 * by a newer worker still parses, and a reader that does not know the key
 * shows the refusal code alone.
 */
export const storedMutationRefusalSchema = z.object({
  key: z.string().max(64),
  args: z.record(z.string(), z.unknown()),
});

/** Key and arguments as one checked detail, or null when this reader does not know it. */
export function parseMutationRefusal(value: unknown): MutationRefusalDetail | null {
  const parsed = mutationRefusalDetailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The refusal of a call after foreign text, as facts. Every origin the run
 * carries has a source: one no place recorded (an older caller) is named as
 * a part of the prompt rather than left out, because a refusal that names
 * fewer sources than there are is the failure this exists for.
 */
export function untrustedRefusalDetail(input: {
  toolName: string;
  untrustedOrigins: readonly UntrustedOrigin[];
  marks: readonly ForeignMark[];
  proposalsReachable: boolean;
  chat: boolean;
  /** Whether the loop froze this call for an approval (issue #427). */
  callPresentable?: boolean;
  /** The call's number in its run. */
  call?: number;
}): MutationRefusalDetail {
  const marks = [...input.marks];
  for (const origin of input.untrustedOrigins) {
    if (!marks.some((mark) => mark.origin === origin)) {
      marks.push({ via: 'context', origin, part: 'prompt', count: 1 });
    }
  }
  return {
    key: 'untrustedContext',
    args: {
      tool: markToolName(input.toolName),
      sources: marks.slice(0, MAX_REFUSAL_SOURCES),
      moreSources: Math.max(0, marks.length - MAX_REFUSAL_SOURCES),
      ways: mutationWaysOut({
        toolName: input.toolName,
        proposalsReachable: input.proposalsReachable,
        chat: input.chat,
        marks,
        ...(input.callPresentable === undefined ? {} : { callPresentable: input.callPresentable }),
      }),
      ...(input.call === undefined ? {} : { call: input.call }),
    },
  };
}
