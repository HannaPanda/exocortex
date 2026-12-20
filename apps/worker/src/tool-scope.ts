import {
  guidedPagesOf,
  isAutonomousCreateTool,
  isAutonomousWriteTool,
  isAutonomyEligibleTool,
  type MutationScope,
} from '@exocortex/contracts';
import { type AnyToolDefinition } from '@exocortex/mcp-tools';

/** What a run was granted (issues #208 and #397), from its snapshot. */
export interface RunGrant {
  pageIds: readonly string[];
  subtreeIds: readonly string[];
}

/** The page itself followed by its ancestors, nearest first, as the tree stands now. */
export type AncestorChain = (documentId: string) => Promise<readonly string[]>;

/**
 * Whether a page acts on later runs (issue #425): an AI rule page, a
 * template or a profile's rule page, as the database says at the call.
 */
export type GuidesRuns = (documentId: string) => Promise<boolean>;

/**
 * The grant as `decideMutation` reads it (issue #208, ADR-118), or
 * `undefined` for a run without one. The target is the document the call
 * names: every one of `AUTONOMOUS_WRITE_TOOLS` takes the page it writes as
 * `documentId` and puts it into the route's path, and `exo_page_create`
 * takes the page it creates under as `parentId` (issue #397); the API
 * compares the same value again. A payload that does not parse names none,
 * and is refused outside the grant before it is refused as invalid.
 *
 * With a subtree in the grant the target's place in the tree is read here,
 * at the call, never from a list kept since the run started: a page moved
 * out of a granted subtree is outside it from the next call on. Whether the
 * page a content write changes acts on later runs is read the same way
 * (issue #425).
 */
export async function mutationScopeFor(input: {
  grant: RunGrant | undefined;
  tool: AnyToolDefinition;
  argumentsJson: string;
  /** Pages this run may still create in its subtrees. */
  newPagesLeft: number;
  ancestorChain: AncestorChain | undefined;
  guidesRuns?: GuidesRuns | undefined;
}): Promise<MutationScope | undefined> {
  const pageIds = input.grant?.pageIds ?? [];
  const subtreeIds = input.grant?.subtreeIds ?? [];
  const { tool } = input;
  if ((pageIds.length === 0 && subtreeIds.length === 0) || !tool.mutating) return undefined;
  const creates = isAutonomousCreateTool(tool.name);
  const target = isAutonomousWriteTool(tool.name)
    ? stringField(input.argumentsJson, 'documentId')
    : creates
      ? stringField(input.argumentsJson, 'parentId')
      : null;
  const targetChain =
    target === null || subtreeIds.length === 0 || input.ancestorChain === undefined
      ? []
      : await input.ancestorChain(target);
  // A content write only: a new page under such a page is an ordinary page.
  const guidesRuns =
    target !== null && !creates && input.guidesRuns !== undefined
      ? { targetGuidesRuns: await input.guidesRuns(target) }
      : {};
  return {
    pageIds,
    subtreeIds,
    toolEligible: isAutonomyEligibleTool(tool.name),
    target,
    targetChain,
    creates,
    newPagesLeft: input.newPagesLeft,
    ...guidesRuns,
  };
}

/**
 * Whether a call of a run without a grant changes a page that acts on later
 * runs (issue #431): any of the pages one of `GUIDED_PAGE_TOOLS` names, and
 * for a call that takes a subtree along (archiving, restoring, a move into
 * another workspace) any page under it, as the database says at the call.
 * `undefined` when the tool names none or nobody can ask; the API asks again
 * either way. Without a subtree question the page alone is asked.
 */
export async function guidedTargetOf(input: {
  tool: AnyToolDefinition;
  argumentsJson: string;
  guidesRuns: GuidesRuns | undefined;
  subtreeGuidesRuns?: GuidesRuns | undefined;
}): Promise<boolean | undefined> {
  if (!input.tool.mutating || input.guidesRuns === undefined) return undefined;
  const { pageIds, subtreeRootIds } = guidedPagesOf(input.tool.name, input.argumentsJson);
  if (pageIds.length === 0) return undefined;
  const page = input.guidesRuns;
  const subtree = input.subtreeGuidesRuns ?? page;
  const answers = await Promise.all([
    ...[...new Set(pageIds)].map((id) => page(id)),
    ...[...new Set(subtreeRootIds)].map((id) => subtree(id)),
  ]);
  return answers.some(Boolean);
}

function stringField(argumentsJson: string, field: 'documentId' | 'parentId'): string | null {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const named = (parsed as Record<string, unknown>)[field];
    return typeof named === 'string' && named.length > 0 ? named : null;
  } catch {
    return null;
  }
}
