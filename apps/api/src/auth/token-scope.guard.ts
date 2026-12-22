import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  appTokenMayRequest,
  autonomousCreateParent,
  autonomousWriteTarget,
  type DeclaredRequestClass,
  guidedPageWrite,
  isAutonomousResearchRoute,
  requestClassFor,
  requiredScopeForRequest,
  runTokenMayRequest,
  tokenMayRequest,
  writeModeAllows,
} from '@exocortex/auth';
import { MAX_AUTONOMOUS_NEW_PAGES_PER_RUN } from '@exocortex/contracts';
import {
  loadAncestorChain,
  pageGuidesRuns,
  type PrismaClient,
  subtreeGuidesRuns,
} from '@exocortex/database';

import { AppError } from '../common/app-error';
import { isHttpContext } from '../common/http-context';
import { PRISMA } from '../platform/platform.module';

import { READS_ONLY_ROUTE } from './request-class.decorator';
import { routedPathOf } from './request-path';
import { type AuthenticatedRequest } from './session.guard';

/**
 * Narrows what a persistent `exo_` API token may do.
 *
 * Without this, a token is the account: every workspace, every document,
 * deletion, the admin API, and the power to mint further tokens. That is far
 * more authority than an MCP client or a cron job needs, and all of it leaks at
 * once when the token does -- into a CI log, a chat message, a stolen laptop.
 *
 * Runs after `SessionGuard` (which resolves the credential) and before
 * `AdminGuard` (which checks the *user's* role). The two are independent on
 * purpose: an administrator holding a read-only token must still be refused the
 * admin API, and a token scoped to `admin` grants nothing to a user who is not
 * one.
 *
 * Cookie sessions pass through untouched: a human at a browser already is
 * the account. A service token is minted per AI run or job from a session
 * that was itself authorized, so it is held only where that is not enough:
 * the worker's `ai-tools` token never makes a person's request (issue #425,
 * `runTokenMayRequest`), a run in the direct mode never changes a page that
 * acts on later runs by itself (issue #431, `guidedPageWrite`), and a run
 * held to a write mode (issue #141) is held to it here. The `mcp-tools`
 * loopback token of an OAuth connector is the person's own MCP client and is
 * held by none of these. A signed-in app's access token (issue #434) is held
 * to `appTokenMayRequest`.
 */
/** The session `SessionGuard` gives the worker's `ai-tools` service token. */
const WORKER_SESSION = 'service:ai-tools';

@Injectable()
export class TokenScopeGuard implements CanActivate {
  /**
   * `prisma` is optional so the unit tests that only exercise the mode can
   * build the guard without a database; without it no scoped write is ever
   * let through.
   */
  constructor(
    private readonly reflector: Reflector,
    @Optional() @Inject(PRISMA) private readonly prisma?: PrismaClient,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!isHttpContext(context)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const declared = this.declaredOf(context);
    // A person's requests (issue #425): the admin class and the writes that
    // change who may reach what or decide for a person are never made with
    // the worker's token, in any write mode. An OAuth connector's loopback
    // token (`mcp-tools`) is the person's own MCP client and keeps the MCP
    // surface (ADR-025).
    const workerToken =
      request.exocortexCredential === 'service_token' &&
      request.exocortexSession?.sessionId === WORKER_SESSION;
    if (
      workerToken &&
      !runTokenMayRequest(request.method, routedPathOf(request), declared, request.body)
    ) {
      throw new AppError(
        'run_person_only',
        'A run of the built-in AI may not make this request; a person does',
      );
    }
    // Pages that act on later runs (issue #431): a run of the built-in AI in
    // the direct mode proposes a change to one instead of making it. The
    // other modes refuse every such write below already; a job of the worker
    // carries no run and writes as the person who set it up.
    if (
      workerToken &&
      request.exocortexAiRunId !== undefined &&
      request.exocortexWriteMode === undefined
    ) {
      await this.assertNoGuidedPage(request);
    }
    // A run of the built-in AI held to a write mode (issue #141): the mode is
    // signed into its service token, so the refusal happens here, on the
    // server, whatever the tool loop decided.
    if (
      request.exocortexCredential === 'service_token' &&
      request.exocortexWriteMode !== undefined
    ) {
      const path = routedPathOf(request);
      const requestClass = requestClassFor(request.method, path, declared);
      if (writeModeAllows(request.exocortexWriteMode, requestClass)) return true;
      // Scoped autonomy (issue #208, ADR-118): a proposing run may change
      // the text of a page a person granted it, and nothing else.
      if (
        request.exocortexWriteMode === 'propose' &&
        requestClass === 'write' &&
        (await this.grantsPage(request, path))
      ) {
        return true;
      }
      throw new AppError(
        'api_token_insufficient_scope',
        `This run may not make a '${requestClass}' request in the '${request.exocortexWriteMode}' mode`,
      );
    }
    // A signed-in app (issue #434, ADR-138): chat, conversations, their
    // files and reading, decided from the same request class as every token.
    if (request.exocortexCredential === 'app_token') {
      if (appTokenMayRequest(request.method, routedPathOf(request), declared)) return true;
      throw new AppError(
        'api_token_insufficient_scope',
        'A signed-in app may not make this request',
      );
    }
    if (request.exocortexCredential !== 'api_token') return true;

    // The route that answers, not the spelling that arrived (issue #420): the
    // router decodes a path before matching it, so a check on the raw string
    // could be told one route while the router runs another.
    const path = routedPathOf(request);
    if (tokenMayRequest(request.exocortexTokenScopes ?? [], request.method, path, declared)) {
      return true;
    }
    const required = requiredScopeForRequest(request.method, path, declared);

    throw new AppError(
      'api_token_insufficient_scope',
      `This API token does not carry the '${required}' scope`,
    );
  }

  /**
   * What the handler says about itself (issue #399): `@ReadsOnly()` on the
   * method, never on a controller, so a read is declared route by route.
   */
  private declaredOf(context: ExecutionContext): DeclaredRequestClass {
    return { readsOnly: this.reflector.get<boolean>(READS_ONLY_ROUTE, context.getHandler()) };
  }

  /**
   * Refuses a direct run's write that would change a page acting on later
   * runs (issue #431, ADR-121 addendum): its text, title, description,
   * place, standing or row values, or a restore from one of its snapshots, whatever page the
   * path names; archiving, restoring or moving a page into another workspace
   * also for every page under it. Asked of the database at the request, like
   * a grant; without
   * one nothing that could be such a write is let through.
   */
  private async assertNoGuidedPage(request: AuthenticatedRequest): Promise<void> {
    const write = guidedPageWrite(request.method, routedPathOf(request), request.body);
    if (write === null) return;
    const prisma = this.prisma;
    if (prisma === undefined) throw guidesRunsRefusal();
    const pages = [...write.documentIds];
    if (write.snapshotId !== null) {
      const snapshot = await prisma.documentSnapshot.findUnique({
        where: { id: write.snapshotId },
        select: { documentId: true },
      });
      if (snapshot !== null) pages.push(snapshot.documentId);
    }
    for (const page of new Set(pages)) {
      if (await pageGuidesRuns(prisma, page)) throw guidesRunsRefusal();
    }
    for (const root of new Set(write.subtreeRootIds)) {
      if (await subtreeGuidesRuns(prisma, root)) throw guidesRunsRefusal();
    }
  }

  /**
   * Whether the run behind this token may make this write. Asked of the
   * database on every request, never of the request: the run must still be
   * running, belong to the token's account and hold a grant whose pages are
   * in its own snapshot and still in its work item's grant. A content write
   * must name one of those pages, or a page under one of the granted
   * subtrees as the hierarchy stands now (issue #397), and never one that
   * acts on later runs (issue #425); a new page must be an
   * ordinary page under such a subtree, and the run must still have one of
   * its new pages left. Searching and fetching the web are open to a scoped
   * run as they are to a direct one (ADR-033), since a grant exists for
   * research. A withdrawn grant stops the next write; a later grant never
   * reaches a run that started without it.
   */
  private async grantsPage(request: AuthenticatedRequest, path: string): Promise<boolean> {
    const target = autonomousWriteTarget(request.method, path);
    const parent =
      target === null ? autonomousCreateParent(request.method, path, request.body) : null;
    const research = isAutonomousResearchRoute(request.method, path);
    const runId = request.exocortexAiRunId;
    const prisma = this.prisma;
    if (target === null && parent === null && !research) return false;
    if (runId === undefined || prisma === undefined) return false;
    const grant = await heldGrant(prisma, runId, request.exocortexSession?.userId);
    if (grant === null) return false;
    if (target === null && parent === null) {
      return grant.pages.length + grant.subtrees.length > 0;
    }
    if (target !== null && grant.pages.includes(target)) return assertOrdinaryPage(prisma, target);
    const page = target ?? parent ?? '';
    if (grant.subtrees.length === 0) return false;
    const chain = await loadAncestorChain(prisma, page);
    if (!chain.some((id) => grant.subtrees.includes(id))) return false;
    if (target !== null) return assertOrdinaryPage(prisma, target);
    return reserveNewPage(prisma, runId);
  }
}

/**
 * The pages and subtrees the run behind a token still holds: in its own
 * snapshot and still in its work item's grant, while it is running, for the
 * account it belongs to. `null` for anything else.
 */
async function heldGrant(
  prisma: PrismaClient,
  runId: string,
  userId: string | undefined,
): Promise<{ pages: string[]; subtrees: string[] } | null> {
  const run = await prisma.aiRun.findUnique({
    where: { id: runId },
    select: {
      createdById: true,
      status: true,
      autonomousPageIds: true,
      autonomousSubtreeIds: true,
      workItem: { select: { autonomousPageIds: true, autonomousSubtreeIds: true } },
    },
  });
  if (run === null || run.createdById !== userId || run.status !== 'RUNNING') return null;
  if (run.workItem === null) return null;
  return {
    pages: held(run.autonomousPageIds, run.workItem.autonomousPageIds),
    subtrees: held(run.autonomousSubtreeIds, run.workItem.autonomousSubtreeIds),
  };
}

/** A direct run's write to a page that acts on later runs (issue #431). */
function guidesRunsRefusal(): AppError {
  return new AppError(
    'run_guides_runs',
    'This page acts on later runs; a run of the built-in AI proposes a change to it instead',
  );
}

/**
 * A granted write reaches an ordinary page only (issue #425, ADR-121
 * addendum). A rule page, a template or a profile's rule page acts on every
 * later run, so a grant is never the way to change one: the run proposes
 * the change instead, and a person applies it. Asked of the page as it is
 * at this request, like the tree.
 */
async function assertOrdinaryPage(prisma: PrismaClient, documentId: string): Promise<boolean> {
  if (!(await pageGuidesRuns(prisma, documentId))) return true;
  throw new AppError(
    'autonomy_guides_runs',
    'This page acts on later runs; a granted run proposes a change to it instead',
  );
}

/**
 * Spends one of the run's new pages (issue #397), reserved before the page
 * exists: one conditional update, so two calls in parallel cannot both take
 * the last. A creation that fails afterwards still spent it.
 */
async function reserveNewPage(prisma: PrismaClient, runId: string): Promise<boolean> {
  const reserved = await prisma.aiRun.updateMany({
    where: { id: runId, autonomousPagesCreated: { lt: MAX_AUTONOMOUS_NEW_PAGES_PER_RUN } },
    data: { autonomousPagesCreated: { increment: 1 } },
  });
  if (reserved.count === 1) return true;
  throw new AppError(
    'autonomy_new_page_limit',
    `This run has created the ${MAX_AUTONOMOUS_NEW_PAGES_PER_RUN} pages one run may create in its granted subtrees`,
  );
}

/** The ids in the run's snapshot that its work item still grants. */
function held(snapshot: readonly string[], current: readonly string[]): string[] {
  const now = new Set(current);
  return snapshot.filter((id) => now.has(id));
}
