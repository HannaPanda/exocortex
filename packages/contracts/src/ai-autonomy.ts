import { z } from 'zod';

import {
  aiAutonomyReviewModeSchema,
  type AiMutationPolicy,
  type AiWriteMode,
  strictestWriteMode,
} from './ai-trust';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Scoped autonomy (issue #208, ADR-118): pages a person granted a piece of
 * delegated work, which its runs of the built-in AI may change by themselves
 * even after reading foreign text.
 *
 * Not a second authorization layer. A scoped run is an ordinary proposing run
 * (ADR-070) whose service token names its run, and the API lets exactly one
 * kind of request through that the proposing mode would refuse: a content
 * write on a page the run's snapshot and the work item's current grant both
 * name. Everything else the run wants to change is a proposal, as before. The
 * grant is a person's act in the browser, read from the database when the run
 * starts and again on every write; nothing the model reads, writes or passes
 * as an argument can widen it.
 */

/** How many pages one work item may grant. Narrow on purpose: a grant is a list somebody read. */
export const MAX_AUTONOMOUS_PAGES = 20;

/**
 * How many subtrees one work item may grant (issue #397, ADR-121). A subtree
 * is a root page with everything under it, now and later, so each one is a
 * larger decision than a page and the list is shorter.
 */
export const MAX_AUTONOMOUS_SUBTREES = 5;

/**
 * How many new pages one run may create in its granted subtrees (issue
 * #397). Counted on the run by the API, which reserves one before the page
 * is created; a creation that fails afterwards still spent it.
 */
export const MAX_AUTONOMOUS_NEW_PAGES_PER_RUN = 10;

/**
 * The tools that may write a granted page without a person in between. Each
 * one changes a page's text and nothing else, through one of the routes
 * `autonomousWriteTarget` in `@exocortex/auth` lets through; renaming,
 * moving, trashing, sharing, comments, settings and everything that reaches
 * outside stay proposals or refusals.
 */
export const AUTONOMOUS_WRITE_TOOLS = [
  'exo_page_write',
  'exo_page_patch',
  'exo_page_section_write',
  'exo_page_block_update',
] as const;

/**
 * The reporting tools a scoped run keeps after foreign text: its work item's
 * result and notes, a working state, and a question to a person. Delegating
 * and waiting on children are left out, because they start further runs.
 */
export const AUTONOMOUS_REPORT_TOOLS = [
  'exo_work_item_update',
  'exo_work_item_note',
  'exo_work_item_checkpoint',
  'exo_attention_request',
  'exo_attention_withdraw',
  'exo_chat_ask',
] as const;

/**
 * The tool that creates a page in a granted subtree (issue #397). An
 * ordinary page only, under a parent the subtree holds; a database, a
 * project, a template or a page extracted out of another one stay proposals.
 */
export const AUTONOMOUS_CREATE_TOOLS = ['exo_page_create'] as const;

/**
 * The tools that change a page a run names, with the argument naming it
 * (issue #431): its text, title, description, place, standing or a row's values, each
 * through a route `guidedPageWrite` in `@exocortex/auth` names. A run asks
 * whether such a page acts on later runs before the call, in every write
 * mode, and proposes the change instead; the API asks again. Making a page a
 * rule or a template is not here: those tools are a person's (ADR-025).
 */
export const GUIDED_PAGE_TOOLS: Readonly<Record<string, 'documentId' | 'rowId' | 'rowIds'>> = {
  exo_page_write: 'documentId',
  exo_page_patch: 'documentId',
  exo_page_section_write: 'documentId',
  exo_page_block_update: 'documentId',
  exo_page_extract_section: 'documentId',
  exo_page_rename: 'documentId',
  exo_page_description_set: 'documentId',
  exo_page_move: 'documentId',
  exo_page_archive: 'documentId',
  exo_page_restore: 'documentId',
  exo_page_restore_snapshot: 'documentId',
  exo_page_restore_blocks: 'documentId',
  exo_attachment_embed_urls: 'documentId',
  exo_database_row_update: 'rowId',
  exo_database_rows_update: 'rowIds',
  exo_database_rows_trash: 'rowIds',
};

/**
 * The tools of `GUIDED_PAGE_TOOLS` whose call takes every page under the
 * named one along: archiving or restoring it, trashing rows (issue #431).
 * A move does when it names a workspace to go to.
 */
const GUIDED_SUBTREE_TOOLS: readonly string[] = [
  'exo_page_archive',
  'exo_page_restore',
  'exo_database_rows_trash',
];

/**
 * The pages a call of one of `GUIDED_PAGE_TOOLS` names, read from its raw
 * arguments, and those of them whose whole subtree goes with the call.
 */
export function guidedPagesOf(
  toolName: string,
  argumentsJson: string,
): { pageIds: string[]; subtreeRootIds: string[] } {
  const none = { pageIds: [], subtreeRootIds: [] };
  const field = Object.hasOwn(GUIDED_PAGE_TOOLS, toolName)
    ? GUIDED_PAGE_TOOLS[toolName]
    : undefined;
  if (field === undefined) return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    return none;
  }
  if (typeof parsed !== 'object' || parsed === null) return none;
  const args = parsed as Record<string, unknown>;
  // Hiding a description is the page's look, like its layout (ADR-121).
  if (toolName === 'exo_page_description_set' && args.description === undefined) return none;
  const named = args[field];
  const pageIds = (Array.isArray(named) ? named : [named]).filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  const subtree =
    GUIDED_SUBTREE_TOOLS.includes(toolName) ||
    (toolName === 'exo_page_move' && typeof args.workspaceId === 'string');
  return { pageIds, subtreeRootIds: subtree ? pageIds : [] };
}

export function isAutonomousWriteTool(name: string): boolean {
  return (AUTONOMOUS_WRITE_TOOLS as readonly string[]).includes(name);
}

export function isAutonomousCreateTool(name: string): boolean {
  return (AUTONOMOUS_CREATE_TOOLS as readonly string[]).includes(name);
}

/** Whether a scoped run may call this tool after foreign text (any of the three lists). */
export function isAutonomyEligibleTool(name: string): boolean {
  return (
    isAutonomousWriteTool(name) ||
    isAutonomousCreateTool(name) ||
    (AUTONOMOUS_REPORT_TOOLS as readonly string[]).includes(name)
  );
}

/**
 * The two behaviours a work item can ask for. `strict` is ADR-030 and ADR-070
 * unchanged and the default; `scoped` is a non-empty grant. There is no third:
 * a mode that writes anywhere after foreign text is a separate decision with
 * its own design, never a setting.
 */
export const WORK_ITEM_AUTONOMY_MODES = ['strict', 'scoped'] as const;
export type WorkItemAutonomyMode = (typeof WORK_ITEM_AUTONOMY_MODES)[number];

/** A granted page as a reader sees it; `null` title for a page that is gone or out of reach. */
export const autonomousPageSchema = z.object({
  id: idSchema,
  title: z.string().nullable(),
});
export type AutonomousPage = z.infer<typeof autonomousPageSchema>;

/** What a work item grants its runs (issue #208), on its detail. */
export const workItemAutonomySchema = z.object({
  mode: z.enum(WORK_ITEM_AUTONOMY_MODES),
  pages: z.array(autonomousPageSchema),
  /**
   * Roots granted with everything under them (issue #397): their text, the
   * text of every page below, and new sub-pages up to
   * `newPagesPerRun` per run.
   */
  subtrees: z.array(autonomousPageSchema),
  /** `MAX_AUTONOMOUS_NEW_PAGES_PER_RUN`, said beside the subtrees. */
  newPagesPerRun: z.number().int().nonnegative(),
  grantedBy: z.object({ id: idSchema, name: z.string() }).nullable(),
  grantedAt: isoDateTimeSchema.nullable(),
  /**
   * Why a run would still not use the grant, when something stricter holds
   * (the write mode is `read_only`, the workspace refuses writes after
   * foreign text, mutating tools are off, or the AI has no tools at all).
   * `null` when the grant holds.
   */
  blockedBy: z.enum(['read_only', 'mutations_disabled', 'policy_deny', 'tools_off']).nullable(),
  /**
   * What happens to a granted write after foreign text in this workspace
   * (issue #397): `ai.autonomyReview` as it resolves here.
   */
  review: aiAutonomyReviewModeSchema,
});
export type WorkItemAutonomy = z.infer<typeof workItemAutonomySchema>;

/**
 * Granting or withdrawing. Two empty lists are Strict. Only a person at the
 * browser may send it; the API refuses every token, the built-in AI's
 * included, the way publishing a workflow is refused (ADR-080). A request
 * that leaves `subtreeIds` out withdraws the subtrees: the request is the
 * whole grant, never a patch of it.
 */
export const setWorkItemAutonomyRequestSchema = z.object({
  pageIds: z.array(idSchema).max(MAX_AUTONOMOUS_PAGES),
  subtreeIds: z.array(idSchema).max(MAX_AUTONOMOUS_SUBTREES).default([]),
});
export type SetWorkItemAutonomyRequest = z.infer<typeof setWorkItemAutonomyRequestSchema>;

/** What a run is held to, once the grant meets everything stricter. */
export interface RunAutonomy {
  writeMode: AiWriteMode;
  /** The granted pages this run may write; empty for every run that is not scoped. */
  pageIds: string[];
  /** The granted subtree roots (issue #397); empty for every run that is not scoped. */
  subtreeIds: string[];
}

/**
 * The run's write mode and its granted pages, decided once when it starts.
 *
 * The grant only ever narrows: a run with one is proposing everywhere but the
 * granted pages, whatever the workspace allowed before. A stricter layer
 * wins: `read_only`, a policy of `deny`, mutating tools switched off and an
 * eval replay each leave the run without a grant.
 */
export function resolveRunAutonomy(input: {
  grantedPageIds: readonly string[];
  /** Absent for a caller that knows only pages. */
  grantedSubtreeIds?: readonly string[];
  writeMode: AiWriteMode;
  policy: AiMutationPolicy;
  mutatingToolsEnabled: boolean;
  /** An eval attempt replays a frozen case and never writes what people use (ADR-074). */
  evalRun: boolean;
}): RunAutonomy {
  const pageIds = [...new Set(input.grantedPageIds)];
  const subtreeIds = [...new Set(input.grantedSubtreeIds ?? [])];
  if (
    (pageIds.length === 0 && subtreeIds.length === 0) ||
    input.evalRun ||
    !input.mutatingToolsEnabled ||
    input.policy === 'deny' ||
    input.writeMode === 'read_only'
  ) {
    return { writeMode: input.writeMode, pageIds: [], subtreeIds: [] };
  }
  return { writeMode: strictestWriteMode(input.writeMode, 'propose'), pageIds, subtreeIds };
}

/** What stops a grant from holding, for the work item's detail; `null` when nothing does. */
export function autonomyBlockedBy(input: {
  writeMode: AiWriteMode;
  policy: AiMutationPolicy;
  mutatingToolsEnabled: boolean;
  /** `ai.toolsEnabled`; absent counts as on. */
  toolsEnabled?: boolean;
}): WorkItemAutonomy['blockedBy'] {
  if (input.toolsEnabled === false) return 'tools_off';
  if (!input.mutatingToolsEnabled) return 'mutations_disabled';
  if (input.policy === 'deny') return 'policy_deny';
  if (input.writeMode === 'read_only') return 'read_only';
  return null;
}
