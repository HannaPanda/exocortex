import { z } from 'zod';

/**
 * Python a run of the built-in AI may execute (issue #209, ADR-144). The
 * container's own limits are the broker's (`packages/sandbox/src/policy.ts`);
 * these are what the tool takes and what of the answer reaches the model.
 */

/** Answered by the worker's loop, which matches on this name. */
export const CODE_EXECUTION_TOOL_NAME = 'exo_code_execute';

export const CODE_EXECUTION_LIMITS = {
  maxCodeChars: 50_000,
  maxInputChars: 200_000,
  maxShownOutputChars: 12_000,
  maxShownErrorChars: 4_000,
} as const;

/** What a run's record keeps of a program: how it ran, never what it said. */
export const aiRunCodeExecutionSchema = z.object({
  /** The interpreter and its version. */
  runtime: z.string().max(60),
  /** Null when the program was stopped before it could end by itself. */
  exitCode: z.number().int().nullable(),
  /** Which limit ended it; null when it ended by itself. */
  stopped: z.enum(['time', 'output', 'memory', 'aborted']).nullable(),
  durationMs: z.number().int().nonnegative(),
  codeChars: z.number().int().nonnegative(),
});
export type AiRunCodeExecution = z.infer<typeof aiRunCodeExecutionSchema>;
