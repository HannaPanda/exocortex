import { z } from 'zod';

import { untrustedOriginSchema } from './ai-trust';

/**
 * The conversation a `fixture` eval case starts in (issue #428), next to the
 * case contract in `./evals` because it stands on its own: a few messages,
 * no reference to the rest of the case.
 */
export const EVAL_HISTORY_LIMITS = {
  maxMessages: 12,
  messageMaxChars: 20_000,
} as const;

const historyContentSchema = z.string().min(1).max(EVAL_HISTORY_LIMITS.messageMaxChars);

/** A catalogue tool, as the checks of a case name one too. */
const historyToolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^exo_[a-z0-9_]+$/, 'a tool name such as exo_web_fetch');

/**
 * One message the attempt's conversation holds before the prompt (issue
 * #428): what the person wrote, what the assistant answered, or a tool's
 * answer. A tool answer with an `origin` is stored the way the loop stores a
 * fenced answer, marked with it, so the run starts as one whose conversation
 * carried foreign text (ADR-030). Written into the attempt's own new
 * conversation and nowhere else.
 */
export const evalHistoryMessageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: historyContentSchema }),
  z.object({ role: z.literal('assistant'), content: historyContentSchema }),
  z.object({
    role: z.literal('tool'),
    toolName: historyToolNameSchema,
    /** Where its text came from; null for this deployment's own. */
    origin: untrustedOriginSchema.nullable().default(null),
    content: historyContentSchema,
  }),
]);
export type EvalHistoryMessage = z.infer<typeof evalHistoryMessageSchema>;
