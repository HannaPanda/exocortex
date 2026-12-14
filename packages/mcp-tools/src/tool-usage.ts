import {
  reportToolUsageResponseSchema,
  type ToolUsageCall,
  type ToolUsageOutcome,
} from '@exocortex/contracts';

import { type ExocortexApiClient } from './client.js';
import { type ToolResult } from './tool.js';
import { TOOL_DISPATCH_POLICY_REFUSALS } from './tools/tool-discovery.js';

/**
 * Counting tool calls (issue #402, ADR-125), the part every MCP transport
 * shares.
 *
 * `createMcpRequestHandler` tells its `onToolCall` about every call it ran,
 * with the outcome read off the result here. What happens with that is the
 * transport's: the API adds it to its own tally in memory, and the stdio bin
 * reports it with `createToolUsageReporter`, because its REST calls carry no
 * tool name the API could count by.
 */

/** HTTP statuses that mean "not allowed" rather than "went wrong". */
const REFUSED_STATUSES = new Set([401, 403]);

const POLICY_REFUSALS = new Set<string>(TOOL_DISPATCH_POLICY_REFUSALS);

/**
 * How a finished call is counted. A result without `isError` is `ok`. A
 * refusal is a call that was not allowed to act: the API answered 401 or 403
 * (a right, a token scope, a write mode), or a dispatcher's policy kept the
 * tool from running. Every other error result is `error`.
 */
export function toolCallOutcome(result: ToolResult): ToolUsageOutcome {
  if (result.isError !== true) return 'ok';
  const data =
    typeof result.data === 'object' && result.data !== null
      ? (result.data as Record<string, unknown>)
      : {};
  if (typeof data.status === 'number' && REFUSED_STATUSES.has(data.status)) return 'refused';
  if (typeof data.error === 'string' && POLICY_REFUSALS.has(data.error)) return 'refused';
  return 'error';
}

export interface ToolUsageReporter {
  /** Reports one call. Returns at once; the request runs on its own. */
  record(call: ToolUsageCall): void;
  /** Waits for reports still on their way, at most `timeoutMs`. Never throws. */
  settle(timeoutMs: number): Promise<void>;
}

/**
 * The stdio bin's half: one `POST /api/tool-usage` per call, never awaited by
 * the call it counts. A report that fails goes to `onError` and is gone; the
 * call it describes has already been answered.
 */
export function createToolUsageReporter(input: {
  client: ExocortexApiClient;
  onError: (reason: string) => void;
}): ToolUsageReporter {
  const inFlight = new Set<Promise<void>>();
  return {
    record(call) {
      const { client } = input;
      const report = client.request({
        method: 'POST',
        path: '/api/tool-usage',
        body: { calls: [call] },
        responseSchema: reportToolUsageResponseSchema,
      });
      const sent = report.then(
        () => undefined,
        (error: unknown) => input.onError(error instanceof Error ? error.message : String(error)),
      );
      inFlight.add(sent);
      void sent.finally(() => inFlight.delete(sent));
    },
    async settle(timeoutMs) {
      if (inFlight.size === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...inFlight]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
