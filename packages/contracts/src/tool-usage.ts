import { z } from 'zod';

/**
 * How often each tool is called, over all three surfaces (issue #402,
 * ADR-125).
 *
 * The built-in AI counts in the worker, MCP over HTTP in the API's own
 * handler, and the stdio bin reports its calls to `POST /api/tool-usage`,
 * because a subprocess that calls the REST API per tool leaves no tool name
 * anywhere the API could see it. What is kept is a number per day, tool,
 * surface, outcome and dispatcher: never an argument, an answer, a page or
 * the person who called.
 */

/** Where a tool was called from. */
export const TOOL_USAGE_SURFACES = ['ai', 'mcp-http', 'mcp-stdio'] as const;
export const toolUsageSurfaceSchema = z.enum(TOOL_USAGE_SURFACES);
export type ToolUsageSurface = z.infer<typeof toolUsageSurfaceSchema>;

/**
 * How a call ended. `refused` is a call that was not allowed to act (a right,
 * a token scope, a write mode, a dispatcher's or the tool loop's policy);
 * `error` is everything else that did not succeed.
 */
export const TOOL_USAGE_OUTCOMES = ['ok', 'error', 'refused'] as const;
export const toolUsageOutcomeSchema = z.enum(TOOL_USAGE_OUTCOMES);
export type ToolUsageOutcome = z.infer<typeof toolUsageOutcomeSchema>;

/** A tool name as the catalogue spells it, and nothing that could carry content. */
export const toolUsageNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,99}$/u, 'A tool name is lower case letters, digits and underscores');

/** The most calls one report may carry; the stdio bin sends one per call. */
export const MAX_TOOL_USAGE_REPORT_CALLS = 20;

/** One counted call, as a caller reports it. */
export const toolUsageCallSchema = z
  .object({
    tool: toolUsageNameSchema,
    outcome: toolUsageOutcomeSchema,
    /** The dispatcher that ran it (`exo_tool_read`); absent for a direct call. */
    via: toolUsageNameSchema.optional(),
  })
  .strict();
export type ToolUsageCall = z.infer<typeof toolUsageCallSchema>;

/**
 * `POST /api/tool-usage`: what the stdio bin reports. The surface is not part
 * of it; the route is the stdio bin's, so the API writes `mcp-stdio` itself.
 */
export const reportToolUsageRequestSchema = z
  .object({
    calls: z.array(toolUsageCallSchema).min(1).max(MAX_TOOL_USAGE_REPORT_CALLS),
  })
  .strict();
export type ReportToolUsageRequest = z.infer<typeof reportToolUsageRequestSchema>;

/** How many calls the API took, and how many it left out as no tool of its catalogue. */
export const reportToolUsageResponseSchema = z.object({
  counted: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
});
export type ReportToolUsageResponse = z.infer<typeof reportToolUsageResponseSchema>;
