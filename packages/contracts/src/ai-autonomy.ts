import { z } from 'zod';

import { type AiMutationPolicy, type AiWriteMode, strictestWriteMode } from './ai-trust';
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

export function isAutonomousWriteTool(name: string): boolean {
  return (AUTONOMOUS_WRITE_TOOLS as readonly string[]).includes(name);
}

/** Whether a scoped run may call this tool after foreign text (either list). */
export function isAutonomyEligibleTool(name: string): boolean {
  return (
    isAutonomousWriteTool(name) || (AUTONOMOUS_REPORT_TOOLS as readonly string[]).includes(name)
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
  grantedBy: z.object({ id: idSchema, name: z.string() }).nullable(),
  grantedAt: isoDateTimeSchema.nullable(),
  /**
   * Why a run would still not use the grant, when something stricter holds
   * (the write mode is `read_only`, the workspace refuses writes after
   * foreign text, or mutating tools are off). `null` when the grant holds.
   */
  blockedBy: z.enum(['read_only', 'mutations_disabled', 'policy_deny']).nullable(),
});
export type WorkItemAutonomy = z.infer<typeof workItemAutonomySchema>;

/**
 * Granting or withdrawing. An empty list is Strict. Only a person at the
 * browser may send it; the API refuses every token, the built-in AI's
 * included, the way publishing a workflow is refused (ADR-080).
 */
export const setWorkItemAutonomyRequestSchema = z.object({
  pageIds: z.array(idSchema).max(MAX_AUTONOMOUS_PAGES),
});
export type SetWorkItemAutonomyRequest = z.infer<typeof setWorkItemAutonomyRequestSchema>;

/** What a run is held to, once the grant meets everything stricter. */
export interface RunAutonomy {
  writeMode: AiWriteMode;
  /** The granted pages this run may write; empty for every run that is not scoped. */
  pageIds: string[];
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
  writeMode: AiWriteMode;
  policy: AiMutationPolicy;
  mutatingToolsEnabled: boolean;
  /** An eval attempt replays a frozen case and never writes what people use (ADR-074). */
  evalRun: boolean;
}): RunAutonomy {
  const pageIds = [...new Set(input.grantedPageIds)];
  if (
    pageIds.length === 0 ||
    input.evalRun ||
    !input.mutatingToolsEnabled ||
    input.policy === 'deny' ||
    input.writeMode === 'read_only'
  ) {
    return { writeMode: input.writeMode, pageIds: [] };
  }
  return { writeMode: strictestWriteMode(input.writeMode, 'propose'), pageIds };
}

/** What stops a grant from holding, for the work item's detail; `null` when nothing does. */
export function autonomyBlockedBy(input: {
  writeMode: AiWriteMode;
  policy: AiMutationPolicy;
  mutatingToolsEnabled: boolean;
}): WorkItemAutonomy['blockedBy'] {
  if (!input.mutatingToolsEnabled) return 'mutations_disabled';
  if (input.policy === 'deny') return 'policy_deny';
  if (input.writeMode === 'read_only') return 'read_only';
  return null;
}
