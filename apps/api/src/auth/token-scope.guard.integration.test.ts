import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { generateApiToken, issueServiceToken } from '@exocortex/auth';
import { type ApiEnv, loadApiEnv, loadDotEnv } from '@exocortex/config';
import { MAX_AUTONOMOUS_NEW_PAGES_PER_RUN } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { type AuthService } from './auth.service';
import { SessionGuard } from './session.guard';
import { TokenScopeGuard } from './token-scope.guard';

/**
 * The two guards are tested together against the real database, because the
 * thing worth proving spans both: `SessionGuard` reads the scopes off the row
 * and `TokenScopeGuard` decides on them. Testing either alone would let the
 * wiring between them break silently, which is exactly the failure that would
 * hand a read-only token the admin API.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });
const env: ApiEnv = loadApiEnv({
  NODE_ENV: 'test',
  APP_URL: 'http://localhost:3210',
  DATABASE_URL:
    process.env.DATABASE_URL ?? 'postgresql://exocortex:exocortex@127.0.0.1:5433/exocortex',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
  BETTER_AUTH_URL: 'http://localhost:3210',
  COLLABORATION_TICKET_SECRET: 'b'.repeat(32),
  SERVICE_TOKEN_SECRET: 'c'.repeat(32),
  S3_ENDPOINT: 'http://127.0.0.1:9110',
  S3_BUCKET: 'exocortex',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1026',
  SMTP_FROM: 'eXocortex <no-reply@exocortex.app>',
  PUBLIC_API_URL: 'http://localhost:3211',
  PUBLIC_COLLABORATION_URL: 'ws://localhost:3212',
});

const noSessionAuthService = { verifySession: async () => null } as unknown as AuthService;

let prisma: PrismaClient;
let sessionGuard: SessionGuard;
let userId: string;

let scopeGuard: TokenScopeGuard;

function noopHandler(): void {
  // Intentionally empty: only its identity is used as a metadata-reflection key.
}
class NoopController {}

interface TestRequest {
  headers: { authorization: string };
  method: string;
  url: string;
  body?: unknown;
}

function contextFor(
  authorization: string,
  method: string,
  url: string,
  body?: unknown,
): ExecutionContext {
  const request: TestRequest = { headers: { authorization }, method, url, body };
  return {
    getHandler: () => noopHandler,
    getClass: () => NoopController,
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** Runs the real chain: authenticate, then decide on the scope. */
async function callWith(
  secret: string,
  method: string,
  url: string,
  body?: unknown,
): Promise<boolean> {
  const context = contextFor(`Bearer ${secret}`, method, url, body);
  await sessionGuard.canActivate(context);
  return scopeGuard.canActivate(context);
}

async function tokenWithScopes(scopes: string[]): Promise<string> {
  const generated = generateApiToken();
  await prisma.apiToken.create({
    data: {
      userId,
      name: `Scoped ${scopes.join('+') || 'none'}`,
      tokenHash: generated.tokenHash,
      prefix: generated.prefix,
      scopes,
    },
  });
  return generated.secret;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  sessionGuard = new SessionGuard(noSessionAuthService, new Reflector(), prisma, env, logger);
  scopeGuard = new TokenScopeGuard(new Reflector(), prisma);

  const suffix = Date.now().toString(36);
  const user = await prisma.user.create({
    data: {
      email: `scope-guard-${suffix}@exocortex.test`,
      name: 'Scope User',
      emailVerified: true,
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('TokenScopeGuard', () => {
  it('lets a read token read', async () => {
    const secret = await tokenWithScopes(['read']);
    await expect(callWith(secret, 'GET', '/api/workspaces')).resolves.toBe(true);
  });

  it('refuses to let a read token write', async () => {
    const secret = await tokenWithScopes(['read']);
    await expect(callWith(secret, 'POST', '/api/workspaces')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('refuses to let a read token near the admin API, reading it included', async () => {
    const secret = await tokenWithScopes(['read']);
    await expect(callWith(secret, 'GET', '/api/admin/overview')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('lets a write token write but keeps it out of the admin API', async () => {
    const secret = await tokenWithScopes(['write']);
    await expect(callWith(secret, 'POST', '/api/documents')).resolves.toBe(true);
    await expect(callWith(secret, 'PATCH', '/api/admin/settings')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('stops a write token from minting itself a wider one', async () => {
    const secret = await tokenWithScopes(['write']);
    await expect(callWith(secret, 'POST', '/api/me/api-tokens')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('lets an admin token through everywhere', async () => {
    const secret = await tokenWithScopes(['admin']);
    await expect(callWith(secret, 'GET', '/api/workspaces')).resolves.toBe(true);
    await expect(callWith(secret, 'POST', '/api/documents')).resolves.toBe(true);
    await expect(callWith(secret, 'GET', '/api/admin/overview')).resolves.toBe(true);
  });

  it('grants nothing to a token from before scopes existed', async () => {
    const secret = await tokenWithScopes([]);
    await expect(callWith(secret, 'GET', '/api/workspaces')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('ignores the query string when deciding', async () => {
    const secret = await tokenWithScopes(['read']);
    await expect(callWith(secret, 'GET', '/api/search?q=admin')).resolves.toBe(true);
  });

  it('leaves a cookie session alone', async () => {
    const context = contextFor('', 'POST', '/api/admin/settings');
    const request = context.switchToHttp().getRequest<{ exocortexCredential?: string }>();
    request.exocortexCredential = 'session';
    await expect(scopeGuard.canActivate(context)).resolves.toBe(true);
  });

  it("leaves the worker's service token alone", async () => {
    const context = contextFor('', 'POST', '/api/documents');
    const request = context.switchToHttp().getRequest<{ exocortexCredential?: string }>();
    request.exocortexCredential = 'service_token';
    await expect(scopeGuard.canActivate(context)).resolves.toBe(true);
  });
});

describe('the proposal mode (issue #141, ADR-070)', () => {
  it('lets a propose token propose and report, never write a page or decide', async () => {
    const secret = await tokenWithScopes(['propose']);
    await expect(callWith(secret, 'POST', '/api/workspaces/ws1/changesets')).resolves.toBe(true);
    await expect(callWith(secret, 'PATCH', '/api/work-items/w1')).resolves.toBe(true);
    await expect(callWith(secret, 'POST', '/api/documents/d1/content/patch')).rejects.toMatchObject(
      { code: 'api_token_insufficient_scope' },
    );
    await expect(callWith(secret, 'POST', '/api/changesets/c1/apply')).rejects.toMatchObject({
      code: 'api_token_insufficient_scope',
    });
  });

  it('holds a service token to the write mode signed into it', async () => {
    const mint = (writeMode?: 'read_only' | 'propose') =>
      issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
        runId: 'run-1',
        ...(writeMode === undefined ? {} : { writeMode }),
      }).token;

    const proposing = mint('propose');
    await expect(callWith(proposing, 'GET', '/api/workspaces')).resolves.toBe(true);
    await expect(callWith(proposing, 'POST', '/api/changesets/c1/submit')).resolves.toBe(true);
    await expect(
      callWith(proposing, 'POST', '/api/documents/d1/content/block'),
    ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });

    const reading = mint('read_only');
    await expect(callWith(reading, 'POST', '/api/work-items/w1/notes')).resolves.toBe(true);
    await expect(callWith(reading, 'POST', '/api/workspaces/ws1/changesets')).rejects.toMatchObject(
      { code: 'api_token_insufficient_scope' },
    );

    await expect(callWith(mint(), 'POST', '/api/documents/d1/content/block')).resolves.toBe(true);
  });
});

describe("a person's requests (issue #425)", () => {
  it('refuses them to a service token in every write mode, and leaves the rest alone', async () => {
    const mint = (writeMode?: 'read_only' | 'propose') =>
      issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
        runId: 'run-1',
        ...(writeMode === undefined ? {} : { writeMode }),
      }).token;
    const refused = { code: 'run_person_only' };
    for (const token of [mint(), mint('propose'), mint('read_only')]) {
      for (const [method, path] of [
        ['POST', '/api/documents/d1/shares'],
        ['PATCH', '/api/admin/users/u1/status'],
        ['POST', '/api/workspaces/ws1/automations'],
        ['DELETE', '/api/work-items/w1'],
        ['POST', '/api/changesets/c1/apply'],
        ['POST', '/api/memory/facts/f1/promote'],
      ] as const) {
        await expect(callWith(token, method, path), `${method} ${path}`).rejects.toMatchObject(
          refused,
        );
      }
    }
    // Reading stays with the write mode: a direct run reads the admin reports.
    await expect(callWith(mint(), 'GET', '/api/admin/users')).resolves.toBe(true);
    await expect(callWith(mint(), 'POST', '/api/documents/d1/content')).resolves.toBe(true);
    // A person's own writing token still reaches them; its scope decides.
    const writing = await tokenWithScopes(['write']);
    await expect(callWith(writing, 'POST', '/api/documents/d1/shares')).resolves.toBe(true);
    await expect(callWith(writing, 'POST', '/api/memory/facts/f1/promote')).resolves.toBe(true);
    // So does an OAuth connector's loopback token: the person's own MCP
    // client, which keeps the MCP surface (ADR-025).
    const loopback = issueServiceToken({
      secret: env.SERVICE_TOKEN_SECRET!,
      userId,
      purpose: 'mcp-tools',
      ttlSeconds: 60,
    }).token;
    for (const [method, path] of [
      ['POST', '/api/documents/d1/shares'],
      ['PATCH', '/api/admin/users/u1/status'],
      ['POST', '/api/workspaces/ws1/automations'],
      ['DELETE', '/api/work-items/w1'],
      ['POST', '/api/memory/facts/f1/promote'],
    ] as const) {
      await expect(callWith(loopback, method, path), `${method} ${path}`).resolves.toBe(true);
    }
  });
});

describe('scoped autonomy (issue #208, ADR-118)', () => {
  it('lets a proposing run write the text of a granted page, and nothing else', async () => {
    const suffix = Date.now().toString(36);
    const workspace = await prisma.workspace.create({
      data: { name: `Scoped ${suffix}`, slug: `scoped-${suffix}` },
    });
    try {
      const granted = 'doc_granted_' + suffix;
      const other = 'doc_other_' + suffix;
      const work = await prisma.workItem.create({
        data: {
          workspaceId: workspace.id,
          title: 'Scoped',
          goal: 'Scoped',
          requesterKind: 'HUMAN',
          requesterId: userId,
          autonomousPageIds: [granted],
        },
      });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId: workspace.id,
          createdById: userId,
          provider: 'mock',
          model: 'mock',
          messages: [],
          status: 'RUNNING',
          workItemId: work.id,
          autonomousPageIds: [granted],
        },
      });
      const token = (runId: string, writeMode: 'propose' | 'read_only' = 'propose') =>
        issueServiceToken({
          secret: env.SERVICE_TOKEN_SECRET!,
          userId,
          purpose: 'ai-tools',
          ttlSeconds: 60,
          runId,
          writeMode,
        }).token;
      const refused = { code: 'api_token_insufficient_scope' };

      for (const suffixPath of ['', '/block', '/patch', '/section']) {
        await expect(
          callWith(token(run.id), 'POST', `/api/documents/${granted}/content${suffixPath}`),
        ).resolves.toBe(true);
      }
      for (const [method, path] of [
        ['POST', `/api/documents/${other}/content`],
        ['POST', `/api/documents/${granted}/move`],
        ['PATCH', `/api/documents/${granted}`],
        ['DELETE', `/api/documents/${granted}`],
        ['POST', `/api/documents/${granted}/content/extract-section`],
        ['PATCH', `/api/workspaces/${workspace.id}/settings`],
      ] as const) {
        await expect(callWith(token(run.id), method, path)).rejects.toMatchObject(refused);
      }
      // Granting autonomy is a standing decision, which no service token makes.
      await expect(
        callWith(token(run.id), 'PUT', `/api/work-items/${work.id}/autonomy`),
      ).rejects.toMatchObject({ code: 'run_person_only' });
      // Research is open to the scoped run, as it is to a direct one.
      await expect(
        callWith(token(run.id), 'POST', `/api/workspaces/${workspace.id}/research/fetch`),
      ).resolves.toBe(true);
      await expect(
        callWith(
          token('run-without-grant'),
          'POST',
          `/api/workspaces/${workspace.id}/research/search`,
        ),
      ).rejects.toMatchObject(refused);
      // A read-only run never writes, grant or not.
      await expect(
        callWith(token(run.id, 'read_only'), 'POST', `/api/documents/${granted}/content`),
      ).rejects.toMatchObject(refused);
      // Another run of the same account has no grant of its own.
      await expect(
        callWith(token('run-without-grant'), 'POST', `/api/documents/${granted}/content`),
      ).rejects.toMatchObject(refused);

      // Withdrawn while the run is going: the next write is refused.
      await prisma.workItem.update({ where: { id: work.id }, data: { autonomousPageIds: [] } });
      await expect(
        callWith(token(run.id), 'POST', `/api/documents/${granted}/content`),
      ).rejects.toMatchObject(refused);
      await expect(
        callWith(token(run.id), 'POST', `/api/workspaces/${workspace.id}/research/fetch`),
      ).rejects.toMatchObject(refused);

      // Granted again, but the run has ended: nothing.
      await prisma.workItem.update({
        where: { id: work.id },
        data: { autonomousPageIds: [granted] },
      });
      await prisma.aiRun.update({ where: { id: run.id }, data: { status: 'COMPLETED' } });
      await expect(
        callWith(token(run.id), 'POST', `/api/documents/${granted}/content`),
      ).rejects.toMatchObject(refused);
    } finally {
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });
});

describe('granted subtrees (issue #397, ADR-121)', () => {
  it('lets a run write and create under a granted root, as the tree stands at each call', async () => {
    const suffix = Date.now().toString(36);
    const workspace = await prisma.workspace.create({
      data: { name: `Subtree ${suffix}`, slug: `subtree-${suffix}` },
    });
    try {
      const page = (title: string, parentId: string | null) =>
        prisma.document.create({
          data: {
            workspaceId: workspace.id,
            title,
            parentId,
            orderKey: `a${title}`,
            createdById: userId,
            updatedById: userId,
          },
        });
      const root = await page('root', null);
      const child = await page('child', root.id);
      const grandchild = await page('grandchild', child.id);
      const outside = await page('outside', null);
      const work = await prisma.workItem.create({
        data: {
          workspaceId: workspace.id,
          title: 'Subtree',
          goal: 'Subtree',
          requesterKind: 'HUMAN',
          requesterId: userId,
          autonomousSubtreeIds: [root.id],
        },
      });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId: workspace.id,
          createdById: userId,
          provider: 'mock',
          model: 'mock',
          messages: [],
          status: 'RUNNING',
          workItemId: work.id,
          autonomousSubtreeIds: [root.id],
        },
      });
      const token = issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
        runId: run.id,
        writeMode: 'propose',
      }).token;
      const refused = { code: 'api_token_insufficient_scope' };
      const create = `/api/workspaces/${workspace.id}/documents`;
      const importPath = `/api/workspaces/${workspace.id}/import/markdown`;

      for (const id of [root.id, child.id, grandchild.id]) {
        await expect(callWith(token, 'POST', `/api/documents/${id}/content/patch`)).resolves.toBe(
          true,
        );
      }
      await expect(
        callWith(token, 'POST', `/api/documents/${outside.id}/content`),
      ).rejects.toMatchObject(refused);
      await expect(callWith(token, 'POST', create, { parentId: child.id })).resolves.toBe(true);
      await expect(
        callWith(token, 'POST', importPath, { parentId: root.id, markdown: 'x' }),
      ).resolves.toBe(true);
      for (const body of [
        { parentId: outside.id },
        { parentId: null },
        {},
        { parentId: child.id, type: 'COLLECTION' },
      ]) {
        await expect(callWith(token, 'POST', create, body)).rejects.toMatchObject(refused);
      }
      // Moving, trashing and deleting inside the subtree stay closed.
      for (const [method, path] of [
        ['POST', `/api/documents/${child.id}/move`],
        ['POST', `/api/documents/${child.id}/archive`],
        ['DELETE', `/api/documents/${child.id}`],
        ['PATCH', `/api/documents/${child.id}`],
      ] as const) {
        await expect(callWith(token, method, path)).rejects.toMatchObject(refused);
      }

      // The tree is read at the call: a page moved out is outside.
      await prisma.document.update({ where: { id: child.id }, data: { parentId: null } });
      await expect(
        callWith(token, 'POST', `/api/documents/${grandchild.id}/content`),
      ).rejects.toMatchObject(refused);
      await prisma.document.update({ where: { id: child.id }, data: { parentId: root.id } });

      // Two pages were created above; the rest of the run's allowance, then no more.
      for (let index = 2; index < MAX_AUTONOMOUS_NEW_PAGES_PER_RUN; index += 1) {
        await expect(callWith(token, 'POST', create, { parentId: root.id })).resolves.toBe(true);
      }
      await expect(callWith(token, 'POST', create, { parentId: root.id })).rejects.toMatchObject({
        code: 'autonomy_new_page_limit',
      });
      // Writing the text goes on.
      await expect(callWith(token, 'POST', `/api/documents/${root.id}/content`)).resolves.toBe(
        true,
      );

      // Withdrawn while the run is going: the next write is refused.
      await prisma.workItem.update({ where: { id: work.id }, data: { autonomousSubtreeIds: [] } });
      await expect(
        callWith(token, 'POST', `/api/documents/${child.id}/content`),
      ).rejects.toMatchObject(refused);
    } finally {
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });
});

describe('pages that act on later runs (issue #425, ADR-121 addendum)', () => {
  it('keeps a granted run off rule pages, templates and profile rules, inside its grant', async () => {
    const suffix = Date.now().toString(36);
    const workspace = await prisma.workspace.create({
      data: { name: `Guides ${suffix}`, slug: `guides-${suffix}` },
    });
    try {
      const page = (title: string, parentId: string | null, extra: object = {}) =>
        prisma.document.create({
          data: {
            workspaceId: workspace.id,
            title,
            parentId,
            orderKey: `a${title}`,
            createdById: userId,
            updatedById: userId,
            ...extra,
          },
        });
      const root = await page('root', null);
      const plain = await page('plain', root.id);
      const always = await page('always', root.id, { aiRuleMode: 'ALWAYS' });
      const onDemand = await page('onDemand', root.id, {
        aiRuleMode: 'ON_DEMAND',
        aiRuleTrigger: 'Wenn es um X geht',
      });
      const template = await page('template', root.id);
      await prisma.documentTemplate.create({ data: { documentId: template.id } });
      const profileRule = await page('profileRule', root.id);
      await prisma.agentProfile.create({
        data: { workspaceId: workspace.id, name: 'Rolle', ruleDocumentIds: [profileRule.id] },
      });
      const singleRule = await page('singleRule', null, { aiRuleMode: 'ALWAYS' });
      const work = await prisma.workItem.create({
        data: {
          workspaceId: workspace.id,
          title: 'Guides',
          goal: 'Guides',
          requesterKind: 'HUMAN',
          requesterId: userId,
          autonomousSubtreeIds: [root.id],
          autonomousPageIds: [singleRule.id],
        },
      });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId: workspace.id,
          createdById: userId,
          provider: 'mock',
          model: 'mock',
          messages: [],
          status: 'RUNNING',
          workItemId: work.id,
          autonomousSubtreeIds: [root.id],
          autonomousPageIds: [singleRule.id],
        },
      });
      const token = issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
        runId: run.id,
        writeMode: 'propose',
      }).token;

      await expect(
        callWith(token, 'POST', `/api/documents/${plain.id}/content/patch`),
      ).resolves.toBe(true);
      for (const guided of [always, onDemand, template, profileRule, singleRule]) {
        for (const suffixPath of ['', '/block', '/patch', '/section']) {
          await expect(
            callWith(token, 'POST', `/api/documents/${guided.id}/content${suffixPath}`),
            guided.title,
          ).rejects.toMatchObject({ code: 'autonomy_guides_runs' });
        }
      }
      // Making a page one, or taking that away, is no grant's either: since
      // issue #431 it is a person's act for every run.
      for (const [method, path, body] of [
        ['PATCH', `/api/documents/${plain.id}`, { aiRuleMode: 'always' }],
        ['PATCH', `/api/documents/${always.id}`, { aiRuleMode: 'off' }],
        ['POST', `/api/workspaces/${workspace.id}/templates`, { documentId: plain.id }],
        ['PATCH', `/api/templates/${template.id}`, { description: 'x' }],
        ['DELETE', `/api/templates/${template.id}`, undefined],
      ] as const) {
        await expect(
          callWith(token, method, path, body),
          `${method} ${path}`,
        ).rejects.toMatchObject({ code: 'run_person_only' });
      }
      // A new page under a rule page is an ordinary page.
      await expect(
        callWith(token, 'POST', `/api/workspaces/${workspace.id}/documents`, {
          parentId: always.id,
        }),
      ).resolves.toBe(true);
      // Switched off, the page is an ordinary one again.
      await prisma.document.update({ where: { id: always.id }, data: { aiRuleMode: 'OFF' } });
      await expect(callWith(token, 'POST', `/api/documents/${always.id}/content`)).resolves.toBe(
        true,
      );
    } finally {
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });
});

describe('pages that act on later runs, in every write mode (issue #431)', () => {
  it('keeps a direct run off rule pages, templates and profile rules, and off the flags', async () => {
    const suffix = Date.now().toString(36);
    const workspace = await prisma.workspace.create({
      data: { name: `Guided ${suffix}`, slug: `guided-${suffix}` },
    });
    try {
      const page = (title: string, extra: object = {}) =>
        prisma.document.create({
          data: {
            workspaceId: workspace.id,
            title,
            orderKey: `a${title}`,
            createdById: userId,
            updatedById: userId,
            ...extra,
          },
        });
      const plain = await page('plain');
      const always = await page('always', { aiRuleMode: 'ALWAYS' });
      const onDemand = await page('onDemand', {
        aiRuleMode: 'ON_DEMAND',
        aiRuleTrigger: 'Wenn es um X geht',
      });
      const template = await page('template');
      await prisma.documentTemplate.create({ data: { documentId: template.id } });
      const profileRule = await page('profileRule');
      await prisma.agentProfile.create({
        data: { workspaceId: workspace.id, name: 'Rolle', ruleDocumentIds: [profileRule.id] },
      });
      const ruleSnapshot = await prisma.documentSnapshot.create({
        data: { documentId: always.id, yjsState: Buffer.from([0, 0]), reason: 'MANUAL' },
      });
      const run = (writeMode?: 'propose' | 'read_only') =>
        issueServiceToken({
          secret: env.SERVICE_TOKEN_SECRET!,
          userId,
          purpose: 'ai-tools',
          ttlSeconds: 60,
          runId: `run-guided-${suffix}`,
          ...(writeMode === undefined ? {} : { writeMode }),
        }).token;
      const direct = run();
      const guidedRefusal = { code: 'run_guides_runs' };

      // Every change of a page's text, title, place or standing.
      const changes = (id: string): [string, string, unknown][] => [
        ['POST', `/api/documents/${id}/content`, {}],
        ['POST', `/api/documents/${id}/content/block`, {}],
        ['POST', `/api/documents/${id}/content/patch`, {}],
        ['POST', `/api/documents/${id}/content/section`, {}],
        ['POST', `/api/documents/${id}/content/extract-section`, {}],
        ['POST', `/api/documents/${id}/move`, {}],
        ['POST', `/api/documents/${id}/archive`, {}],
        ['POST', `/api/documents/${id}/restore`, {}],
        ['PATCH', `/api/documents/${id}`, { title: 'x' }],
        ['PATCH', `/api/documents/${id}/values`, {}],
        ['PATCH', `/api/documents/db1/rows/values`, { rowIds: [plain.id, id] }],
        ['POST', `/api/documents/db1/rows/trash`, { rowIds: [id] }],
      ];
      for (const guided of [always, onDemand, template, profileRule]) {
        for (const [method, path, body] of changes(guided.id)) {
          await expect(
            callWith(direct, method, path, body),
            `${guided.title} ${method} ${path}`,
          ).rejects.toMatchObject(guidedRefusal);
        }
      }
      // A rule page's snapshot, named under another page's path.
      for (const restore of ['restore', 'restore-blocks']) {
        await expect(
          callWith(
            direct,
            'POST',
            `/api/documents/${plain.id}/snapshots/${ruleSnapshot.id}/${restore}`,
          ),
          restore,
        ).rejects.toMatchObject(guidedRefusal);
      }
      // An ordinary page is written as before, and a rule page's look too.
      for (const [method, path, body] of changes(plain.id)) {
        await expect(callWith(direct, method, path, body), `${method} ${path}`).resolves.toBe(true);
      }
      await expect(
        callWith(direct, 'PATCH', `/api/documents/${always.id}`, { layout: 'wide' }),
      ).resolves.toBe(true);
      // Proposing the change is the way, and a new page under a rule is ordinary.
      await expect(
        callWith(direct, 'POST', `/api/workspaces/${workspace.id}/changesets`, {}),
      ).resolves.toBe(true);
      await expect(
        callWith(direct, 'POST', `/api/workspaces/${workspace.id}/documents`, {
          parentId: always.id,
        }),
      ).resolves.toBe(true);

      // Making a page a rule or a template, changing or taking that away, is
      // a person's act in every write mode.
      const flags: [string, string, unknown][] = [
        ['PATCH', `/api/documents/${plain.id}`, { aiRuleMode: 'always' }],
        ['PATCH', `/api/documents/${always.id}`, { aiRuleMode: 'off' }],
        ['PATCH', `/api/documents/${onDemand.id}`, { aiRuleTrigger: 'Immer' }],
        ['PATCH', `/api/documents/${always.id}`, { aiRulePriority: 1 }],
        ['POST', `/api/workspaces/${workspace.id}/templates`, { documentId: plain.id }],
        ['PATCH', `/api/templates/${template.id}`, { description: 'x' }],
        ['DELETE', `/api/templates/${template.id}`, undefined],
      ];
      for (const token of [direct, run('propose'), run('read_only')]) {
        for (const [method, path, body] of flags) {
          await expect(
            callWith(token, method, path, body),
            `${method} ${path}`,
          ).rejects.toMatchObject({ code: 'run_person_only' });
        }
      }
      // Using a template stays open.
      await expect(
        callWith(direct, 'POST', `/api/templates/${template.id}/pages`, {}),
      ).resolves.toBe(true);

      // A parent with a rule page under it (review of the first slice):
      // archiving or restoring it takes the rule along, and moving it into
      // another workspace carries the rule there. Moving it within its
      // workspace and writing its text stay open.
      const parent = await page('parent');
      const nested = await page('nested', { parentId: parent.id, aiRuleMode: 'ALWAYS' });
      for (const [method, path, body] of [
        ['POST', `/api/documents/${parent.id}/archive`, {}],
        ['POST', `/api/documents/${parent.id}/restore`, {}],
        ['POST', `/api/documents/${parent.id}/move`, { workspaceId: 'ws-elsewhere' }],
        ['POST', `/api/documents/db1/rows/trash`, { rowIds: [parent.id] }],
      ] as const) {
        await expect(
          callWith(direct, method, path, body),
          `${method} ${path}`,
        ).rejects.toMatchObject(guidedRefusal);
      }
      for (const [method, path, body] of [
        ['POST', `/api/documents/${parent.id}/move`, { parentId: plain.id }],
        ['POST', `/api/documents/${parent.id}/content`, {}],
      ] as const) {
        await expect(callWith(direct, method, path, body), `${method} ${path}`).resolves.toBe(true);
      }
      await prisma.document.update({ where: { id: nested.id }, data: { aiRuleMode: 'OFF' } });
      await expect(
        callWith(direct, 'POST', `/api/documents/${parent.id}/archive`, {}),
      ).resolves.toBe(true);

      // Switched off, the page is an ordinary one again.
      await prisma.document.update({ where: { id: onDemand.id }, data: { aiRuleMode: 'OFF' } });
      await expect(
        callWith(direct, 'POST', `/api/documents/${onDemand.id}/content`, {}),
      ).resolves.toBe(true);

      // People and their own clients keep what they had: a writing token, an
      // OAuth connector's loopback token, and the worker's own jobs, which
      // carry no run (an automation acts as the person who wrote it).
      const writing = await tokenWithScopes(['write']);
      const loopback = issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'mcp-tools',
        ttlSeconds: 60,
      }).token;
      const job = issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
      }).token;
      for (const token of [writing, loopback, job]) {
        for (const [method, path, body] of changes(always.id)) {
          await expect(callWith(token, method, path, body), `${method} ${path}`).resolves.toBe(
            true,
          );
        }
      }
      for (const token of [writing, loopback]) {
        for (const [method, path, body] of flags) {
          await expect(callWith(token, method, path, body), `${method} ${path}`).resolves.toBe(
            true,
          );
        }
      }
    } finally {
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });
});

describe('an eval sandbox (issue #146)', () => {
  it('confines a service token with a page root to that branch, and nothing else', async () => {
    const mint = (pageRootId?: string) =>
      issueServiceToken({
        secret: env.SERVICE_TOKEN_SECRET!,
        userId,
        purpose: 'ai-tools',
        ttlSeconds: 60,
        runId: 'run-eval',
        ...(pageRootId === undefined ? {} : { pageRootId }),
      }).token;
    const confined = contextFor(`Bearer ${mint('doc-sandbox')}`, 'GET', '/api/workspaces');
    await sessionGuard.canActivate(confined);
    expect(confined.switchToHttp().getRequest<{ exocortexPageScopes?: unknown }>()).toMatchObject({
      exocortexPageScopes: {
        tokenId: 'run:run-eval',
        declared: true,
        scopes: [{ documentId: 'doc-sandbox', scope: 'SUBTREE' }],
      },
    });

    const free = contextFor(`Bearer ${mint()}`, 'GET', '/api/workspaces');
    await sessionGuard.canActivate(free);
    expect(
      free.switchToHttp().getRequest<{ exocortexPageScopes?: unknown }>().exocortexPageScopes,
    ).toBeUndefined();
  });
});
