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

/** The longest window the overview reads: the rows are kept 400 days. */
export const MAX_TOOL_USAGE_DAYS = 400;

/** `GET /api/admin/tool-usage`: the window, and which tools to show. */
export const toolUsageQuerySchema = z.object({
  /** The last so many days, today included. 30 when absent. */
  days: z.coerce.number().int().min(1).max(MAX_TOOL_USAGE_DAYS).default(30),
  /** Only the calls of one surface; every surface when absent. */
  surface: toolUsageSurfaceSchema.optional(),
  /** Only the catalogue tools nobody called in the window. */
  unused: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type ToolUsageQuery = z.infer<typeof toolUsageQuerySchema>;

const count = z.number().int().nonnegative();

/** Calls per surface; `total` is their sum. */
export const toolUsageSurfaceCountsSchema = z.object({
  ai: count,
  'mcp-http': count,
  'mcp-stdio': count,
  total: count,
});
export type ToolUsageSurfaceCounts = z.infer<typeof toolUsageSurfaceCountsSchema>;

export const toolUsageOutcomeCountsSchema = z.object({
  ok: count,
  error: count,
  refused: count,
});
export type ToolUsageOutcomeCounts = z.infer<typeof toolUsageOutcomeCountsSchema>;

/** One tool in the overview. */
export const toolUsageToolSchema = z.object({
  tool: z.string(),
  /**
   * Where the catalogue offers it: `ai`, `mcp`, and the two narrow HTTP
   * surfaces `research` and `memory`. The compact endpoint's search and
   * dispatchers say `mcp`. Empty for a name the catalogue no longer has.
   */
  offeredOn: z.array(z.enum(['ai', 'mcp', 'research', 'memory'])),
  /** Calls in the window, per surface. */
  calls: toolUsageSurfaceCountsSchema,
  outcomes: toolUsageOutcomeCountsSchema,
  /** Of `calls.total`, the ones a dispatcher (`exo_tool_read`, ...) ran. */
  viaDispatcher: count,
  /**
   * The latest call the count knows, inside the window or before it (as far
   * back as rows are kept); null when it never saw one.
   */
  lastCalledAt: z.string().datetime().nullable(),
});
export type ToolUsageTool = z.infer<typeof toolUsageToolSchema>;

export const toolUsageResponseSchema = z.object({
  days: z.number().int().positive(),
  /** First day of the window, `YYYY-MM-DD`, UTC. */
  from: z.string(),
  surface: toolUsageSurfaceSchema.nullable(),
  unused: z.boolean(),
  /** The earliest day the count holds at all; null while it is empty. */
  countedSince: z.string().nullable(),
  totals: z.object({
    calls: toolUsageSurfaceCountsSchema,
    outcomes: toolUsageOutcomeCountsSchema,
  }),
  /**
   * Of the catalogue tools the surface offers (`ai` and `mcp` together when
   * none is named), how many there are and how many nobody called in the
   * window.
   */
  catalogueCount: count,
  unusedCount: count,
  /** Most called first, then by name; the unused ones by name. */
  tools: z.array(toolUsageToolSchema),
});
export type ToolUsageResponse = z.infer<typeof toolUsageResponseSchema>;
