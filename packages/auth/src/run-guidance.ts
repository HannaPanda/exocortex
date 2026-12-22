/**
 * Pages that act on later runs of the built-in AI (issue #431, ADR-121
 * addendum): an AI rule page, a template and a page an agent profile adds to
 * its role. A run changes such a page only as a proposal (ADR-070), in every
 * write mode, and making a page one of them, or taking that away, is a
 * person's act. Whether a page is one is the database's question
 * (`pageGuidesRuns` in `@exocortex/database`, `subtreeGuidesRuns` for a
 * page with everything under it), asked by `TokenScopeGuard` of the pages
 * this module names.
 */

/** The fields of `PATCH /api/documents/:id` that make a page an AI rule, or change or end that. */
export const RUN_GUIDANCE_FIELDS = ['aiRuleMode', 'aiRuleTrigger', 'aiRulePriority'] as const;

const DOCUMENT_ROUTE = /^\/api\/documents\/([^/]+)$/u;

/**
 * Whether a request makes a page an AI rule, or changes or ends that: a
 * `PATCH` of the page naming one of `RUN_GUIDANCE_FIELDS`. Read from the body
 * before the route's own validation, so a field that is merely present counts.
 */
export function setsRunGuidance(method: string, path: string, body: unknown): boolean {
  if (method.toUpperCase() !== 'PATCH' || !DOCUMENT_ROUTE.test(path)) return false;
  if (typeof body !== 'object' || body === null) return false;
  return RUN_GUIDANCE_FIELDS.some((field) => Object.hasOwn(body, field));
}

/** The pages a request names and what it changes of them. */
export interface GuidedPageWrite {
  /** The pages whose text, title, place, standing or row values change. */
  documentIds: string[];
  /**
   * Pages whose whole subtree goes with the write: archiving or restoring
   * takes every page under it out of force or back, and a move into another
   * workspace carries every page under it there. Asked of every page below.
   */
  subtreeRootIds: string[];
  /** A snapshot whose content a restore writes, asked for the page it belongs to. */
  snapshotId: string | null;
}

/** The page's text: the four writes and taking a section out of it. */
const CONTENT_ROUTE =
  /^\/api\/documents\/([^/]+)\/content(?:\/(?:block|patch|section|extract-section))?$/u;

/** A database row's values: a template row hands them to every row made from it. */
const VALUES_ROUTE = /^\/api\/documents\/([^/]+)\/values$/u;

/**
 * Whether a page is in force, with everything under it: a rule page in the
 * trash is none, and restoring its parent brings it back.
 */
const STANDING_ROUTE = /^\/api\/documents\/([^/]+)\/(?:archive|restore)$/u;

/** A move: the page itself, and its subtree when it names a workspace to go to. */
const MOVE_ROUTE = /^\/api\/documents\/([^/]+)\/move$/u;

/** A restore writes a snapshot's content; the snapshot names its own page. */
const SNAPSHOT_RESTORE =
  /^\/api\/documents\/([^/]+)\/snapshots\/([^/]+)\/(?:restore|restore-blocks)$/u;

/** Batch writes on a database's rows, which name the rows in the body. */
const ROW_VALUES_ROUTE = /^\/api\/documents\/[^/]+\/rows\/values$/u;
const ROW_TRASH_ROUTE = /^\/api\/documents\/[^/]+\/rows\/trash$/u;

/**
 * The pages a write would change in a way that reaches later runs when a page
 * acts on them: its text, its title or description, its place, whether it is in force (its
 * own and that of every page under it), or a row's values. `null` for every
 * other request, a new page under such a page included, because that is an
 * ordinary page. Whether a named page acts on later runs is the caller's
 * question, asked of the database at the request. The body is read before
 * validation; anything that is not plainly a string names nothing and the
 * route refuses it.
 */
export function guidedPageWrite(
  method: string,
  path: string,
  body: unknown,
): GuidedPageWrite | null {
  const verb = method.toUpperCase();
  if (verb === 'POST') return postedGuidedWrite(path, body);
  if (verb !== 'PATCH') return null;
  const row = VALUES_ROUTE.exec(path)?.[1];
  if (row !== undefined) return pages([decoded(row)]);
  if (ROW_VALUES_ROUTE.test(path)) return pages(stringsOf(fieldOf(body, 'rowIds')));
  const page = DOCUMENT_ROUTE.exec(path)?.[1];
  if (page === undefined) return null;
  // The description stands under the title and says what the page is for
  // (issue #451), so it counts as the title does.
  if (fieldOf(body, 'title') === undefined && fieldOf(body, 'description') === undefined) {
    return null;
  }
  return pages([decoded(page)]);
}

function postedGuidedWrite(path: string, body: unknown): GuidedPageWrite | null {
  const content = CONTENT_ROUTE.exec(path)?.[1];
  if (content !== undefined) return pages([decoded(content)]);
  const standing = STANDING_ROUTE.exec(path)?.[1];
  if (standing !== undefined) return pages([decoded(standing)], true);
  const moved = MOVE_ROUTE.exec(path)?.[1];
  if (moved !== undefined) {
    return pages([decoded(moved)], typeof fieldOf(body, 'workspaceId') === 'string');
  }
  const restore = SNAPSHOT_RESTORE.exec(path);
  if (restore?.[1] !== undefined && restore[2] !== undefined) {
    return { ...pages([decoded(restore[1])]), snapshotId: decoded(restore[2]) };
  }
  if (ROW_TRASH_ROUTE.test(path)) return pages(stringsOf(fieldOf(body, 'rowIds')), true);
  return null;
}

function pages(documentIds: string[], withSubtrees = false): GuidedPageWrite {
  return { documentIds, subtreeRootIds: withSubtrees ? documentIds : [], snapshotId: null };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function fieldOf(body: unknown, field: string): unknown {
  if (typeof body !== 'object' || body === null || !Object.hasOwn(body, field)) return undefined;
  return (body as Record<string, unknown>)[field];
}

/** The id as the router decodes it; one that does not decode stays as it came. */
function decoded(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
