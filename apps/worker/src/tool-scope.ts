import {
  isAutonomousWriteTool,
  isAutonomyEligibleTool,
  type MutationScope,
} from '@exocortex/contracts';
import { type AnyToolDefinition } from '@exocortex/mcp-tools';

/**
 * The grant as `decideMutation` reads it (issue #208, ADR-118), or
 * `undefined` for a run without one. The target is the document the call
 * names: every one of `AUTONOMOUS_WRITE_TOOLS` takes the page it writes as
 * `documentId` and puts it into the route's path, which is what the API
 * compares again. A payload that does not parse names none, and is refused
 * outside the grant before it is refused as invalid.
 */
export function mutationScopeFor(
  autonomousPageIds: readonly string[] | undefined,
  tool: AnyToolDefinition,
  argumentsJson: string,
): MutationScope | undefined {
  const pageIds = autonomousPageIds ?? [];
  if (pageIds.length === 0 || !tool.mutating) return undefined;
  const target = isAutonomousWriteTool(tool.name) ? documentIdOf(argumentsJson) : null;
  return { pageIds, toolEligible: isAutonomyEligibleTool(tool.name), target };
}

function documentIdOf(argumentsJson: string): string | null {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const named = (parsed as { documentId?: unknown }).documentId;
    return typeof named === 'string' ? named : null;
  } catch {
    return null;
  }
}
