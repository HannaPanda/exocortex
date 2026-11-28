import { z } from 'zod';

import { idSchema } from './primitives';

/**
 * A run's checklist (issue #275, ADR-104).
 *
 * For a task of several steps the built-in AI writes down its plan as a short
 * list and ticks it off while it works. The list is the arguments of its
 * `exo_chat_checklist` calls, which the conversation already keeps verbatim
 * with every assistant turn; the newest valid call of a run is the run's
 * list. Nothing else stores it, so it goes wherever the conversation goes.
 */

export const AI_CHECKLIST_MAX_STEPS = 12;
export const AI_CHECKLIST_STEP_MAX_CHARS = 200;

/** `open` is still to do, `doing` the step in hand, `done` finished. */
export const aiChecklistStepStatusSchema = z.enum(['open', 'doing', 'done']);
export type AiChecklistStepStatus = z.infer<typeof aiChecklistStepStatusSchema>;

export const aiChecklistStepSchema = z.object({
  text: z.string().trim().min(1).max(AI_CHECKLIST_STEP_MAX_CHARS),
  status: aiChecklistStepStatusSchema,
});
export type AiChecklistStep = z.infer<typeof aiChecklistStepSchema>;

/** What the tool takes: the whole list, every time. */
export const aiChecklistInputSchema = z.object({
  steps: z
    .array(aiChecklistStepSchema.extend({ status: aiChecklistStepStatusSchema.default('open') }))
    .min(1)
    .max(AI_CHECKLIST_MAX_STEPS),
});
export type AiChecklistInput = z.infer<typeof aiChecklistInputSchema>;

/** The newest list of one run, as a reader of the conversation gets it. */
export const aiRunChecklistSchema = z.object({
  runId: idSchema,
  steps: z.array(aiChecklistStepSchema),
});
export type AiRunChecklist = z.infer<typeof aiRunChecklistSchema>;
