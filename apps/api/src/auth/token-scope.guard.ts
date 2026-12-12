import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  autonomousWriteTarget,
  type DeclaredRequestClass,
  isAutonomousResearchRoute,
  requestClassFor,
  requiredScopeForRequest,
  tokenHasScope,
  writeModeAllows,
} from '@exocortex/auth';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { isHttpContext } from '../common/http-context';
import { PRISMA } from '../platform/platform.module';

import { READS_ONLY_ROUTE } from './request-class.decorator';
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
 * Cookie sessions and the worker's service tokens pass through untouched. A
 * human at a browser already is the account, and a service token is minted per
 * AI run from a session that was itself authorized -- except when that run is
 * held to a write mode (issue #141), which its token carries and this enforces.
 */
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
    // A run of the built-in AI held to a write mode (issue #141): the mode is
    // signed into its service token, so the refusal happens here, on the
    // server, whatever the tool loop decided.
    if (
      request.exocortexCredential === 'service_token' &&
      request.exocortexWriteMode !== undefined
    ) {
      const path = pathOf(request.url);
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
    if (request.exocortexCredential !== 'api_token') return true;

    const required = requiredScopeForRequest(request.method, pathOf(request.url), declared);
    if (tokenHasScope(request.exocortexTokenScopes ?? [], required)) return true;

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
   * Whether the run behind this token may make this write. Asked of the
   * database on every request, never of the request: the run must still be
   * running, belong to the token's account and hold a grant whose pages are
   * in its own snapshot and still in its work item's grant. A content write
   * must name one of those pages; searching and fetching the web are open to
   * a scoped run as they are to a direct one (ADR-033), since a grant exists
   * for research. A withdrawn grant stops the next write; a later grant never
   * reaches a run that started without it.
   */
  private async grantsPage(request: AuthenticatedRequest, path: string): Promise<boolean> {
    const target = autonomousWriteTarget(request.method, path);
    const research = isAutonomousResearchRoute(request.method, path);
    const runId = request.exocortexAiRunId;
    if ((target === null && !research) || runId === undefined || this.prisma === undefined) {
      return false;
    }
    const run = await this.prisma.aiRun.findUnique({
      where: { id: runId },
      select: {
        createdById: true,
        status: true,
        autonomousPageIds: true,
        workItem: { select: { autonomousPageIds: true } },
      },
    });
    if (
      run === null ||
      run.createdById !== request.exocortexSession?.userId ||
      run.status !== 'RUNNING' ||
      run.workItem === null
    ) {
      return false;
    }
    const current = new Set(run.workItem.autonomousPageIds);
    const held = run.autonomousPageIds.filter((id) => current.has(id));
    return target === null ? held.length > 0 : held.includes(target);
  }
}

/** The request path without the query string; scopes never depend on the query. */
function pathOf(url: string): string {
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}
