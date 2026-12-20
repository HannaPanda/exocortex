/**
 * Pages that act on later runs of the built-in AI (issue #431, ADR-121
 * addendum): an AI rule page, a template and a page an agent profile adds to
 * its role. A run changes such a page only as a proposal (ADR-070), in every
 * write mode, and making a page one of them, or taking that away, is a
 * person's act. Whether a page is one is the database's question
 * (`pageGuidesRuns` in `@exocortex/database`), asked by `TokenScopeGuard` of
 * the pages this module names.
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
  /** A snapshot whose content a restore writes, asked for the page it belongs to. */
  snapshotId: string | null;
}

/** Routes that change the page in their path, with that page as the first group. */
const PAGE_ROUTES: readonly [string, RegExp][] = [
  // The page's text: the four writes and taking a section out of it.
  ['POST', /^\/api\/documents\/([^/]+)\/content(?:\/(?:block|patch|section|extract-section))?$/u],
  // Where it stands and whether it is in force: a rule page in the trash is
  // none, and a page moved to another workspace guides that one's runs.
  ['POST', /^\/api\/documents\/([^/]+)\/(?:move|archive|restore)$/u],
  // A database row's values: a template row hands them to every row made from it.
  ['PATCH', /^\/api\/documents\/([^/]+)\/values$/u],
];

/** A restore writes a snapshot's content; the snapshot names its own page. */
const SNAPSHOT_RESTORE =
  /^\/api\/documents\/([^/]+)\/snapshots\/([^/]+)\/(?:restore|restore-blocks)$/u;

/** Batch writes on a database's rows, which name the rows in the body. */
const ROW_BATCH_ROUTES: readonly [string, RegExp][] = [
  ['PATCH', /^\/api\/documents\/[^/]+\/rows\/values$/u],
  ['POST', /^\/api\/documents\/[^/]+\/rows\/trash$/u],
];

/**
 * The pages a write would change in a way that reaches later runs when the
 * page acts on them: its text, its title, its place, whether it is in force,
 * or a row's values. `null` for every other request, a new page under such a
 * page included, because that is an ordinary page. Whether a named page acts
 * on later runs is the caller's question, asked of the database at the
 * request. Rows of a batch are read from the body before validation; anything
 * that is not plainly a string names nothing and the route refuses it.
 */
export function guidedPageWrite(
  method: string,
  path: string,
  body: unknown,
): GuidedPageWrite | null {
  const verb = method.toUpperCase();
  for (const [routeVerb, pattern] of PAGE_ROUTES) {
    const id = routeVerb === verb ? pattern.exec(path)?.[1] : undefined;
    if (id !== undefined) return { documentIds: [decoded(id)], snapshotId: null };
  }
  const restore = verb === 'POST' ? SNAPSHOT_RESTORE.exec(path) : null;
  if (restore?.[1] !== undefined && restore[2] !== undefined) {
    return { documentIds: [decoded(restore[1])], snapshotId: decoded(restore[2]) };
  }
  const page = verb === 'PATCH' ? DOCUMENT_ROUTE.exec(path)?.[1] : undefined;
  if (page !== undefined) {
    return fieldOf(body, 'title') === undefined
      ? null
      : { documentIds: [decoded(page)], snapshotId: null };
  }
  if (ROW_BATCH_ROUTES.some(([routeVerb, pattern]) => routeVerb === verb && pattern.test(path))) {
    const rows = fieldOf(body, 'rowIds');
    const documentIds = Array.isArray(rows)
      ? rows.filter((row): row is string => typeof row === 'string')
      : [];
    return { documentIds, snapshotId: null };
  }
  return null;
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
