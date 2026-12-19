import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  AuthorizationError,
  generateApiToken,
  type PageScopeRestriction,
  WorkspaceAccessService,
} from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { createShareRequestSchema } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { QueueRegistry, testQueuePrefix } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import { DocumentLinksService } from '../documents/document-links.service';
import { DocumentMoveService } from '../documents/document-move.service';
import { DocumentTrashService } from '../documents/document-trash.service';
import { DocumentTreeService } from '../documents/document-tree.service';
import { DocumentsService } from '../documents/documents.service';
import { ApiTokensService } from '../me/api-tokens.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { PublicSharesService } from './public-shares.service';
import { SharesService } from './shares.service';

/**
 * Page shares against the real database (issue #83, ADR-044).
 *
 * The tests worth having here are the ones about what a share does *not* hand
 * over: the sections above the shared page, the pages beside it, the workspace
 * it lives in. Those are the leaks a sharing feature ships with, because the
 * routes that produce them answer about pages nobody asked for.
 *
 * The second half is the confinement of a credential, which is the same
 * question asked of a token rather than of a person.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });
const correlationId = 'test-correlation';
/** A key of this test's own, so sealing is exercised without the deployment's. */
const LINK_KEY = randomBytes(32).toString('base64');

let prisma: PrismaClient;
let queues: QueueRegistry;
let documents: DocumentsService;
let tree: DocumentTreeService;
let links: DocumentLinksService;
let shares: SharesService;
let publicShares: PublicSharesService;
let access: WorkspaceAccessService;

let workspaceId: string;
let ownerId: string;
let outsiderId: string;
let strangerId: string;
let secretPageId: string;
let sectionId: string;
let sharedPageId: string;
let childPageId: string;

/** What `SessionGuard` would have put in the request context. */
let restriction: PageScopeRestriction | null = null;

const realtime = {
  emit: async () => undefined,
  revoke: async () => undefined,
} as unknown as RealtimeService;
const storage = {
  deleteObject: async () => undefined,
  getObject: async () => undefined,
} as unknown as ObjectStorage;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  queues = new QueueRegistry({
    redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
    logger,
    prefix: testQueuePrefix('api-shares'),
  });
  // The provider is the whole mechanism under test for the second half: it is
  // what `PlatformModule` wires to the request context in production.
  access = new WorkspaceAccessService(prisma, { current: () => restriction });
  const outbox = new OutboxService(prisma, logger);
  documents = new DocumentsService(
    prisma,
    queues,
    logger,
    storage,
    access,
    outbox,
    realtime,
    new DocumentTrashService(prisma, queues, logger, storage, access, outbox, realtime),
    new DocumentMoveService(prisma, queues, logger, access, outbox, realtime),
  );
  tree = new DocumentTreeService(prisma, access);
  links = new DocumentLinksService(prisma, access);
  shares = new SharesService(prisma, logger, access, outbox, realtime, {
    CREDENTIAL_ENCRYPTION_KEY: LINK_KEY,
  });
  publicShares = new PublicSharesService(prisma, storage);

  const suffix = Date.now().toString(36);
  const owner = await prisma.user.create({
    data: { email: `share-owner-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
  });
  ownerId = owner.id;
  const outsider = await prisma.user.create({
    data: { email: `share-guest-${suffix}@exocortex.test`, name: 'Gast', emailVerified: true },
  });
  outsiderId = outsider.id;
  const stranger = await prisma.user.create({
    data: { email: `share-none-${suffix}@exocortex.test`, name: 'Fremd', emailVerified: true },
  });
  strangerId = stranger.id;

  const workspace = await prisma.workspace.create({
    data: {
      name: `Shares ${suffix}`,
      slug: `shares-${suffix}`,
      members: { create: { userId: ownerId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;

  secretPageId = await createPage('Steuerunterlagen');
  sectionId = await createPage('Worldbuilding');
  sharedPageId = await createPage('Cyberpunk', sectionId);
  childPageId = await createPage('Konzerne', sharedPageId);
});

afterAll(async () => {
  await prisma.documentShare.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, outsiderId, strangerId] } } });
  await queues.obliterateAll();
  await queues.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  restriction = null;
  await prisma.documentShare.deleteMany({ where: { workspaceId } });
});

async function createPage(title: string, parentId: string | null = null): Promise<string> {
  const page = await documents.create({
    workspaceId,
    userId: ownerId,
    request: { title, type: 'PAGE', parentId },
    correlationId,
  });
  return page.id;
}

async function shareWith(
  documentId: string,
  email: string,
  permission: 'READ' | 'WRITE',
  scope: 'PAGE_ONLY' | 'SUBTREE',
): Promise<string> {
  const result = await shares.create({
    documentId,
    userId: ownerId,
    request: { kind: 'USER', email, permission, scope, expiresInDays: null },
    correlationId,
  });
  return result.share.id;
}

describe('a share hands over the page and nothing around it', () => {
  it('lets the recipient read the page they were given', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');

    const context = await access.findDocumentContext(sharedPageId, outsiderId);
    expect(context).not.toBeNull();
    expect(context?.grant).toMatchObject({ source: 'share', permission: 'READ' });
    // READ becomes GUEST, which is what every existing policy already means by
    // "may look, may not write".
    expect(context?.role).toBe('GUEST');
  });

  it('does not let them reach the section above it, or an unrelated page', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');

    expect(await access.findDocumentContext(sectionId, outsiderId)).toBeNull();
    expect(await access.findDocumentContext(secretPageId, outsiderId)).toBeNull();
    // A page-only grant does not carry the pages below it either.
    expect(await access.findDocumentContext(childPageId, outsiderId)).toBeNull();
  });

  it('cuts the breadcrumb at the shared page', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');

    const detail = await documents.getDetail(sharedPageId, outsiderId);
    expect(detail.breadcrumb).toEqual([]);
    expect(detail.viaShare).toBe(true);
    expect(detail.canShare).toBe(false);

    // The owner still sees where the page sits.
    const ownerView = await documents.getDetail(sharedPageId, ownerId);
    expect(ownerView.breadcrumb.map((entry) => entry.title)).toEqual(['Worldbuilding']);
    expect(ownerView.canShare).toBe(true);
  });

  it('carries the branch when the grant says SUBTREE, and stops at its root', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'WRITE', 'SUBTREE');

    const child = await access.findDocumentContext(childPageId, outsiderId);
    expect(child?.role).toBe('MEMBER');
    expect(await access.findDocumentContext(sectionId, outsiderId)).toBeNull();
  });

  it('tells nobody but a member who else holds the page', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'SUBTREE');

    const asRecipient = await shares.list(sharedPageId, outsiderId);
    expect(asRecipient.shares).toEqual([]);
    expect(asRecipient.inherited).toEqual([]);

    const asOwner = await shares.list(sharedPageId, ownerId);
    expect(asOwner.shares).toHaveLength(1);
  });

  it('reports a grant a page inherits from a section above it', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sectionId, outsider.email, 'READ', 'SUBTREE');

    const listed = await shares.list(sharedPageId, ownerId);
    expect(listed.shares).toEqual([]);
    expect(listed.inherited).toHaveLength(1);
    expect(listed.inherited[0]?.documentId).toBe(sectionId);
  });

  it('refuses to let a recipient share the page on', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const stranger = await prisma.user.findUniqueOrThrow({ where: { id: strangerId } });
    await shareWith(sharedPageId, outsider.email, 'WRITE', 'SUBTREE');

    await expect(
      shares.create({
        documentId: sharedPageId,
        userId: outsiderId,
        request: {
          kind: 'USER',
          email: stranger.email,
          permission: 'READ',
          scope: 'PAGE_ONLY',
          expiresInDays: null,
        },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('stops backlinks from naming a page the recipient may not read', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');
    await prisma.documentLink.create({
      data: {
        workspaceId,
        sourceDocumentId: secretPageId,
        targetDocumentId: sharedPageId,
        kind: 'PAGE_LINK',
        targetTitle: 'Cyberpunk',
        targetTitleKey: 'cyberpunk',
        context: 'siehe Cyberpunk',
        position: 0,
      },
    });

    const asOwner = await links.list(sharedPageId, ownerId);
    expect(asOwner.incoming).toHaveLength(1);

    const asRecipient = await links.list(sharedPageId, outsiderId);
    expect(asRecipient.incoming).toEqual([]);
  });

  /** Issue #327: a SUBTREE grant has to be walkable without knowing addresses. */
  it('lets a SUBTREE recipient read the branch through the tree, and nothing above it', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'SUBTREE');

    const branch = await tree.getTree(workspaceId, outsiderId, { parentId: sharedPageId });
    expect(branch.nodes.map((node) => node.id)).toEqual([childPageId]);
    // The path stops at the shared page: the section above it is no title here.
    expect(branch.path.map((entry) => entry.id)).toEqual([sharedPageId]);
    expect(branch.archived).toEqual([]);

    // Without a starting point the shared page is the only root, and neither
    // its section nor an unrelated page is in the answer.
    const whole = await tree.getTree(workspaceId, outsiderId);
    expect(whole.nodes.map((node) => node.id)).toEqual([sharedPageId]);
    expect(JSON.stringify(whole)).not.toContain('Worldbuilding');
    expect(JSON.stringify(whole)).not.toContain('Steuerunterlagen');

    // Above the grant is refused exactly like an unknown page.
    await expect(
      tree.getTree(workspaceId, outsiderId, { parentId: sectionId }),
    ).rejects.toBeInstanceOf(AppError);

    // A link inside the branch resolves; one to a page outside it does not.
    const inside = await tree.resolveLink(workspaceId, outsiderId, {
      title: 'Konzerne',
      includeArchived: false,
      limit: 5,
    });
    expect(inside.matches.map((match) => match.id)).toEqual([childPageId]);
    const outside = await tree.resolveLink(workspaceId, outsiderId, {
      documentId: secretPageId,
      includeArchived: false,
      limit: 5,
    });
    expect(outside.matches).toEqual([]);
  });

  it('gives a PAGE_ONLY recipient the page alone, and a revoked one nothing', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');

    const branch = await tree.getTree(workspaceId, outsiderId, { parentId: sharedPageId });
    expect(branch.nodes).toEqual([]);
    expect(branch.totalCount).toBe(0);
    expect(JSON.stringify(branch)).not.toContain('Konzerne');

    await shares.revoke({ shareId, userId: ownerId, correlationId });
    await expect(
      tree.getTree(workspaceId, outsiderId, { parentId: sharedPageId }),
    ).rejects.toThrow();
    // Somebody with no grant at all is refused as before.
    await expect(tree.getTree(workspaceId, strangerId)).rejects.toThrow();
  });

  it('withdraws access the moment the grant is revoked', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');
    expect(await access.findDocumentContext(sharedPageId, outsiderId)).not.toBeNull();

    await shares.revoke({ shareId, userId: ownerId, correlationId });
    expect(await access.findDocumentContext(sharedPageId, outsiderId)).toBeNull();
  });

  it('withdraws access when the grant expires', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');
    await prisma.documentShare.update({
      where: { id: shareId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    expect(await access.findDocumentContext(sharedPageId, outsiderId)).toBeNull();
  });

  it('ends a subtree grant for a page moved out of the branch', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'SUBTREE');
    expect(await access.findDocumentContext(childPageId, outsiderId)).not.toBeNull();

    await documents.move({
      documentId: childPageId,
      userId: ownerId,
      request: { parentId: secretPageId },
      correlationId,
    });
    expect(await access.findDocumentContext(childPageId, outsiderId)).toBeNull();

    // And a page moved *into* the branch becomes shared, which is the direction
    // the move dialog warns about.
    await documents.move({
      documentId: childPageId,
      userId: ownerId,
      request: { parentId: sharedPageId },
      correlationId,
    });
    expect(await access.findDocumentContext(childPageId, outsiderId)).not.toBeNull();
  });
});

describe("the account's own list of grants", () => {
  let colleagueId: string;
  let otherWorkspaceId: string;
  let otherPageId: string;

  const link = {
    kind: 'PUBLIC_LINK',
    permission: 'READ',
    scope: 'PAGE_ONLY',
    expiresInDays: null,
  } as const;

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const colleague = await prisma.user.create({
      data: {
        email: `share-admin-${suffix}@exocortex.test`,
        name: 'Kollegin',
        emailVerified: true,
      },
    });
    colleagueId = colleague.id;
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: colleagueId, role: 'ADMIN' },
    });

    const other = await prisma.workspace.create({
      data: {
        name: `Shares elsewhere ${suffix}`,
        slug: `shares-elsewhere-${suffix}`,
        members: { create: { userId: ownerId, role: 'OWNER' } },
      },
    });
    otherWorkspaceId = other.id;
    const page = await documents.create({
      workspaceId: otherWorkspaceId,
      userId: ownerId,
      request: { title: 'Rezepte', type: 'PAGE', parentId: null },
      correlationId,
    });
    otherPageId = page.id;
  });

  afterAll(async () => {
    await prisma.documentShare.deleteMany({ where: { workspaceId: otherWorkspaceId } });
    await prisma.workspace.deleteMany({ where: { id: otherWorkspaceId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: colleagueId } });
    await prisma.user.deleteMany({ where: { id: colleagueId } });
  });

  beforeEach(async () => {
    await prisma.documentShare.deleteMany({ where: { workspaceId: otherWorkspaceId } });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: otherWorkspaceId, userId: ownerId } },
      data: { role: 'OWNER' },
    });
  });

  it('gathers every workspace, names each one, and leaves out what others shared', async () => {
    await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await shares.create({ documentId: otherPageId, userId: ownerId, request: link, correlationId });
    await shares.create({
      documentId: secretPageId,
      userId: colleagueId,
      request: link,
      correlationId,
    });

    const mine = await shares.listMine(ownerId);
    expect(mine.truncated).toBe(false);
    const named = new Map(mine.shares.map((share) => [share.documentTitle, share.workspaceName]));
    expect([...named.keys()].sort()).toEqual(['Cyberpunk', 'Rezepte']);
    expect(named.get('Cyberpunk')).toMatch(/^Shares [a-z0-9]+$/);
    expect(named.get('Rezepte')).toMatch(/^Shares elsewhere /);
    expect(mine.shares.every((share) => share.canRevoke)).toBe(true);
    // The caller is OWNER in both, so both addresses come back (ADR-044 addendum).
    expect(mine.shares.every((share) => share.token !== null)).toBe(true);
  });

  it('puts live grants before withdrawn ones', async () => {
    const first = await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await shares.create({ documentId: childPageId, userId: ownerId, request: link, correlationId });
    await shares.revoke({ shareId: first.share.id, userId: ownerId, correlationId });

    const mine = await shares.listMine(ownerId);
    expect(mine.shares.map((share) => share.revokedAt === null)).toEqual([true, false]);
  });

  it('puts live grants first in the workspace overview too', async () => {
    const first = await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await shares.create({ documentId: childPageId, userId: ownerId, request: link, correlationId });
    await shares.revoke({ shareId: first.share.id, userId: ownerId, correlationId });

    const overview = await shares.listOutgoing(workspaceId, ownerId);
    expect(overview.shares.map((share) => share.revokedAt === null)).toEqual([true, false]);
  });

  it('keeps a grant the caller can no longer withdraw, and says so', async () => {
    await shares.create({ documentId: otherPageId, userId: ownerId, request: link, correlationId });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: otherWorkspaceId, userId: ownerId } },
      data: { role: 'MEMBER' },
    });

    const mine = await shares.listMine(ownerId);
    const rezepte = mine.shares.find((share) => share.documentId === otherPageId);
    expect(rezepte?.canRevoke).toBe(false);
  });

  it('stays inside the branch a confined credential reaches', async () => {
    await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await shares.create({
      documentId: secretPageId,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await shares.create({ documentId: otherPageId, userId: ownerId, request: link, correlationId });

    restriction = {
      tokenId: 'test-token',
      declared: true,
      scopes: [{ documentId: sectionId, scope: 'SUBTREE' }],
    };
    const mine = await shares.listMine(ownerId);
    expect(mine.shares.map((share) => share.documentTitle)).toEqual(['Cyberpunk']);
  });
});

describe('a public link', () => {
  async function createLink(scope: 'PAGE_ONLY' | 'SUBTREE'): Promise<string> {
    const created = await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: { kind: 'PUBLIC_LINK', permission: 'READ', scope, expiresInDays: null },
      correlationId,
    });
    const token = created.share.token;
    expect(token).not.toBeNull();
    return token as string;
  }

  it('serves the page it names and nothing above it', async () => {
    const token = await createLink('PAGE_ONLY');
    const result = await publicShares.read(token);
    expect(result.page.title).toBe('Cyberpunk');
    expect(result.page.path.map((entry) => entry.title)).toEqual(['Cyberpunk']);
    expect(result.page.children).toEqual([]);

    await expect(publicShares.read(token, sectionId)).rejects.toMatchObject({
      code: 'share_link_invalid',
    });
    await expect(publicShares.read(token, secretPageId)).rejects.toMatchObject({
      code: 'share_link_invalid',
    });
  });

  it('walks down a branch when the link covers one', async () => {
    const token = await createLink('SUBTREE');
    const root = await publicShares.read(token);
    expect(root.page.children.map((child) => child.title)).toContain('Konzerne');

    const child = await publicShares.read(token, childPageId);
    expect(child.page.title).toBe('Konzerne');
    expect(child.page.path.map((entry) => entry.title)).toEqual(['Cyberpunk', 'Konzerne']);
  });

  it('answers the same way for a wrong token and a withdrawn one', async () => {
    const token = await createLink('PAGE_ONLY');
    const share = await prisma.documentShare.findFirstOrThrow({
      where: { documentId: sharedPageId, kind: 'PUBLIC_LINK' },
    });
    await shares.revoke({ shareId: share.id, userId: ownerId, correlationId });

    await expect(publicShares.read(token)).rejects.toMatchObject({
      code: 'share_link_invalid',
    });
    await expect(publicShares.read('a'.repeat(43))).rejects.toMatchObject({
      code: 'share_link_invalid',
    });
  });

  it('cannot carry write permission, at the contract or behind it', async () => {
    // The route would never get this far: the request schema refuses it.
    expect(
      createShareRequestSchema.safeParse({
        kind: 'PUBLIC_LINK',
        permission: 'WRITE',
        scope: 'PAGE_ONLY',
        expiresInDays: null,
      }).success,
    ).toBe(false);

    // And behind it, a caller who bypassed the schema still gets READ: the
    // service hard-codes it and the database has a check constraint under that.
    const created = await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: {
        kind: 'PUBLIC_LINK',
        permission: 'WRITE',
        scope: 'PAGE_ONLY',
        expiresInDays: null,
      },
      correlationId,
    });
    expect(created.share.permission).toBe('READ');

    await expect(
      prisma.documentShare.update({
        where: { id: created.share.id },
        data: { permission: 'WRITE' },
      }),
    ).rejects.toBeTruthy();
  });

  it('shows the address again to whoever may manage shares (ADR-044 addendum)', async () => {
    const token = await createLink('PAGE_ONLY');
    const listed = await shares.list(sharedPageId, ownerId);
    expect(listed.shares[0]?.token).toBe(token);
    expect(listed.shares[0]?.tokenSealed).toBe(true);
    expect(listed.shares[0]?.tokenPrefix).toBe(token.slice(0, 8));

    const overview = await shares.listOutgoing(workspaceId, ownerId);
    expect(overview.shares[0]?.token).toBe(token);
    const mine = await shares.listMine(ownerId);
    expect(mine.shares.find((share) => share.documentId === sharedPageId)?.token).toBe(token);
  });

  it('keeps the address only sealed, never in the clear', async () => {
    const token = await createLink('PAGE_ONLY');
    const row = await prisma.documentShare.findFirstOrThrow({
      where: { documentId: sharedPageId, kind: 'PUBLIC_LINK' },
    });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.tokenCiphertext).not.toBeNull();
  });

  it('shows a member below ADMIN the prefix and nothing more', async () => {
    await createLink('PAGE_ONLY');
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: strangerId, role: 'MEMBER' },
    });
    try {
      const listed = await shares.list(sharedPageId, strangerId);
      expect(listed.shares[0]?.token).toBeNull();
      expect(listed.shares[0]?.tokenSealed).toBe(true);
      expect(listed.shares[0]?.tokenPrefix).toHaveLength(8);
      const overview = await shares.listOutgoing(workspaceId, strangerId);
      expect(overview.shares[0]?.token).toBeNull();
    } finally {
      await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: strangerId } });
    }
  });

  it('stops showing the address once the link is withdrawn', async () => {
    await createLink('PAGE_ONLY');
    const [live] = (await shares.list(sharedPageId, ownerId)).shares;
    await shares.revoke({ shareId: live?.id ?? '', userId: ownerId, correlationId });
    const [withdrawn] = (await shares.list(sharedPageId, ownerId)).shares;
    expect(withdrawn?.token).toBeNull();
  });

  describe('stops serving files once their page is in the trash (issue #179)', () => {
    async function branchWithFile(): Promise<{
      rootId: string;
      middleId: string;
      leafId: string;
      fileOn: (documentId: string) => Promise<string>;
    }> {
      const rootId = await createPage('Archivprobe');
      const middleId = await createPage('Mitte', rootId);
      const leafId = await createPage('Blatt', middleId);
      const fileOn = async (documentId: string): Promise<string> => {
        const attachment = await prisma.attachment.create({
          data: {
            workspaceId,
            documentId,
            filename: 'karte.png',
            mimeType: 'image/png',
            byteSize: 1,
            storageKey: `test/${randomBytes(12).toString('hex')}`,
            createdById: ownerId,
          },
        });
        return attachment.id;
      };
      return { rootId, middleId, leafId, fileOn };
    }

    async function linkTo(documentId: string, scope: 'PAGE_ONLY' | 'SUBTREE'): Promise<string> {
      const created = await shares.create({
        documentId,
        userId: ownerId,
        request: { kind: 'PUBLIC_LINK', permission: 'READ', scope, expiresInDays: null },
        correlationId,
      });
      return created.share.token as string;
    }

    it('refuses a file on an archived page inside a branch', async () => {
      const { rootId, leafId, fileOn } = await branchWithFile();
      const token = await linkTo(rootId, 'SUBTREE');
      const fileId = await fileOn(leafId);
      await expect(publicShares.downloadAttachment(token, fileId, {})).resolves.toBeTruthy();

      await documents.archive({ documentId: leafId, userId: ownerId, correlationId });
      await expect(publicShares.downloadAttachment(token, fileId, {})).rejects.toMatchObject({
        code: 'share_link_invalid',
      });
    });

    it('refuses every file once the shared page itself is archived', async () => {
      const { rootId, leafId, fileOn } = await branchWithFile();
      const pageToken = await linkTo(rootId, 'PAGE_ONLY');
      const branchToken = await linkTo(rootId, 'SUBTREE');
      const onRoot = await fileOn(rootId);
      const onLeaf = await fileOn(leafId);

      await documents.archive({ documentId: rootId, userId: ownerId, correlationId });
      for (const [token, fileId] of [
        [pageToken, onRoot],
        [branchToken, onRoot],
        [branchToken, onLeaf],
      ] as const) {
        await expect(publicShares.downloadAttachment(token, fileId, {})).rejects.toMatchObject({
          code: 'share_link_invalid',
        });
      }
    });

    it('refuses a page and its files under an archived ancestor, whatever the page says', async () => {
      // Archiving cascades, so this state is written by hand: the rule is the
      // chain up to the shared root, not the flag on the page alone.
      const { rootId, middleId, leafId, fileOn } = await branchWithFile();
      const token = await linkTo(rootId, 'SUBTREE');
      const fileId = await fileOn(leafId);
      await prisma.document.update({ where: { id: middleId }, data: { archivedAt: new Date() } });

      await expect(publicShares.read(token, leafId)).rejects.toMatchObject({
        code: 'share_link_invalid',
      });
      await expect(publicShares.downloadAttachment(token, fileId, {})).rejects.toMatchObject({
        code: 'share_link_invalid',
      });
    });

    it('ignores the trash above the shared root', async () => {
      const { rootId, middleId, leafId, fileOn } = await branchWithFile();
      const token = await linkTo(middleId, 'SUBTREE');
      const fileId = await fileOn(leafId);
      await prisma.document.update({ where: { id: rootId }, data: { archivedAt: new Date() } });

      await expect(publicShares.downloadAttachment(token, fileId, {})).resolves.toBeTruthy();
    });
  });

  it('falls back to a hash alone on a deployment without the key', async () => {
    const keyless = new SharesService(
      prisma,
      logger,
      access,
      new OutboxService(prisma, logger),
      realtime,
      {
        CREDENTIAL_ENCRYPTION_KEY: undefined,
      },
    );
    const created = await keyless.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY', expiresInDays: null },
      correlationId,
    });
    expect(created.share.token).not.toBeNull();
    expect(created.share.tokenSealed).toBe(false);
    const [listed] = (await shares.list(sharedPageId, ownerId)).shares;
    expect(listed?.token).toBeNull();
    expect(listed?.tokenSealed).toBe(false);
  });
});

describe('a page-scoped token', () => {
  function confineTo(documentId: string, scope: 'PAGE_ONLY' | 'SUBTREE'): void {
    restriction = { tokenId: 'test-token', declared: true, scopes: [{ documentId, scope }] };
  }

  it('reaches its branch and nothing else', async () => {
    confineTo(sharedPageId, 'SUBTREE');
    expect(await access.findDocumentContext(sharedPageId, ownerId)).not.toBeNull();
    expect(await access.findDocumentContext(childPageId, ownerId)).not.toBeNull();
    expect(await access.findDocumentContext(sectionId, ownerId)).toBeNull();
    expect(await access.findDocumentContext(secretPageId, ownerId)).toBeNull();
  });

  it('is refused outright on a workspace-wide question', async () => {
    confineTo(sharedPageId, 'SUBTREE');
    await expect(access.requireRole(workspaceId, ownerId)).rejects.toBeInstanceOf(
      AuthorizationError,
    );
    await expect(access.findRole(workspaceId, ownerId)).rejects.toMatchObject({
      code: 'token_scope_exceeded',
    });
  });

  it('sees only its branch in the page tree', async () => {
    confineTo(sharedPageId, 'SUBTREE');
    const scoped = await tree.getTree(workspaceId, ownerId);
    const titles = scoped.nodes.map((node) => node.title);
    expect(titles).toEqual(['Cyberpunk']);
    expect(scoped.totalCount).toBe(2);
  });

  it('cannot create a page outside its branch, or at the root', async () => {
    confineTo(sharedPageId, 'SUBTREE');
    await expect(
      documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Nope', type: 'PAGE', parentId: null },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    await expect(
      documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Nope', type: 'PAGE', parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });

    const allowed = await documents.create({
      workspaceId,
      userId: ownerId,
      request: { title: 'Erlaubt', type: 'PAGE', parentId: childPageId },
      correlationId,
    });
    expect(allowed.parentId).toBe(childPageId);
    await prisma.document.delete({ where: { id: allowed.id } });
  });

  it('hands on no branch it only reaches page by page', async () => {
    const tokens = new ApiTokensService(prisma, access);
    const generated = generateApiToken();
    const own = await prisma.apiToken.create({
      data: {
        userId: ownerId,
        name: 'confined minter',
        tokenHash: generated.tokenHash,
        prefix: generated.prefix,
        scopes: ['admin'],
      },
    });
    const caller = { credential: 'api_token' as const, scopes: ['admin'], tokenId: own.id };
    const ask = (scope: 'PAGE_ONLY' | 'SUBTREE') =>
      tokens.create(
        ownerId,
        {
          name: `minted ${scope}`,
          scopes: ['read'],
          pageScopes: [{ documentId: sharedPageId, scope }],
          expiresInDays: null,
        },
        caller,
      );
    try {
      confineTo(sharedPageId, 'PAGE_ONLY');
      await expect(ask('SUBTREE')).rejects.toMatchObject({ code: 'token_scope_exceeded' });
      const narrow = await ask('PAGE_ONLY');
      expect(narrow.token.pageScopes.map((entry) => entry.scope)).toEqual(['PAGE_ONLY']);

      confineTo(sectionId, 'SUBTREE');
      const branch = await ask('SUBTREE');
      expect(branch.token.pageScopes.map((entry) => entry.scope)).toEqual(['SUBTREE']);
    } finally {
      restriction = null;
      await prisma.apiToken.deleteMany({ where: { userId: ownerId } });
    }
  });

  it('reaches nothing once the pages it named are gone', async () => {
    restriction = { tokenId: 'test-token', declared: true, scopes: [] };
    expect(await access.findDocumentContext(sharedPageId, ownerId)).toBeNull();
    expect(await access.findDocumentContext(secretPageId, ownerId)).toBeNull();
  });

  it('leaves an unconfined credential alone', async () => {
    restriction = null;
    expect(await access.findDocumentContext(secretPageId, ownerId)).not.toBeNull();
    const full = await tree.getTree(workspaceId, ownerId);
    expect(full.nodes.length).toBeGreaterThan(1);
  });
});

/**
 * The events the recipient's mail is built from (issue #103).
 *
 * Asserted here rather than at the mail, because this is where the decision
 * is: the worker sends what it is handed, so an event too many is a mail too
 * many and an event that never leaves the transaction is a mail that never
 * goes. The two cases the issue singles out are both about restraint -- a
 * public link has nobody to write to, and a page moved into a shared branch
 * must not write to everybody who holds anything nearby.
 */
describe('a changed grant leaves an event behind', () => {
  interface ShareEvent {
    change: string;
    shareId: string;
    documentId: string;
    granteeId: string;
    actorId: string;
  }

  async function shareEvents(): Promise<ShareEvent[]> {
    const rows = await prisma.outboxEvent.findMany({
      where: { workspaceId, type: 'document.share.changed' },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => row.payload as unknown as ShareEvent);
  }

  beforeEach(async () => {
    await prisma.outboxEvent.deleteMany({ where: { workspaceId } });
  });

  it('records who was given what, and by whom', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');

    expect(await shareEvents()).toEqual([
      {
        change: 'granted',
        shareId,
        documentId: sharedPageId,
        granteeId: outsiderId,
        actorId: ownerId,
      },
    ]);
  });

  it('records a widened permission, and stays quiet about a save that changed nothing', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');
    await prisma.outboxEvent.deleteMany({ where: { workspaceId } });

    await shares.update({
      shareId,
      userId: ownerId,
      request: { permission: 'WRITE' },
      correlationId,
    });
    expect((await shareEvents()).map((event) => event.change)).toEqual(['changed']);

    // The same value again. A dialog that submits every field on every save
    // would otherwise post somebody a letter saying nothing happened.
    await shares.update({
      shareId,
      userId: ownerId,
      request: { permission: 'WRITE', scope: 'PAGE_ONLY' },
      correlationId,
    });
    expect((await shareEvents()).map((event) => event.change)).toEqual(['changed']);
  });

  it('records a withdrawal once, however often it is asked for', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const shareId = await shareWith(sharedPageId, outsider.email, 'READ', 'PAGE_ONLY');
    await prisma.outboxEvent.deleteMany({ where: { workspaceId } });

    await shares.revoke({ shareId, userId: ownerId, correlationId });
    await shares.revoke({ shareId, userId: ownerId, correlationId });
    expect((await shareEvents()).map((event) => event.change)).toEqual(['revoked']);
  });

  it('writes nothing for a public link, neither when it is made nor when it ends', async () => {
    const created = await shares.create({
      documentId: sharedPageId,
      userId: ownerId,
      request: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY', expiresInDays: null },
      correlationId,
    });
    await shares.revoke({ shareId: created.share.id, userId: ownerId, correlationId });

    expect(await shareEvents()).toEqual([]);
  });

  it('writes nothing when a page is moved into a shared branch', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, 'READ', 'SUBTREE');
    await prisma.outboxEvent.deleteMany({ where: { workspaceId } });

    const moved = await documents.create({
      workspaceId,
      userId: ownerId,
      request: { title: 'Wandert', type: 'PAGE', parentId: secretPageId },
      correlationId,
    });
    await documents.move({
      documentId: moved.id,
      userId: ownerId,
      request: { parentId: sharedPageId },
      correlationId,
    });

    // The recipient can now read it, and hears nothing: a reorganization is
    // not an access change anybody asked to be told about, and one move can
    // carry a hundred pages.
    expect(await access.findDocumentContext(moved.id, outsiderId)).not.toBeNull();
    expect(await shareEvents()).toEqual([]);
    await prisma.document.delete({ where: { id: moved.id } });
  });
});

/**
 * Moving a page stays inside what the mover may reach (issue #420).
 *
 * A grant stands in for a role on its pages, so the move policy alone cannot
 * tell a member from a recipient; these are the cases where the difference
 * is the whole point. The worst a WRITE grant may do is what a member of the
 * workspace can undo (ADR-044): a page leaving the workspace is not that, and
 * neither is a page landing somewhere its mover could not have created one.
 */
describe('a move stays inside what the mover may reach', () => {
  let ownWorkspaceId: string;
  let branchA: string;
  let branchB: string;

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const own = await prisma.workspace.create({
      data: {
        name: `Shares own ${suffix}`,
        slug: `shares-own-${suffix}`,
        members: { create: { userId: outsiderId, role: 'OWNER' } },
      },
    });
    ownWorkspaceId = own.id;
    branchA = await createPage('Ast A', childPageId);
    branchB = await createPage('Ast B', childPageId);
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: ownWorkspaceId } });
  });

  async function grant(permission: 'READ' | 'WRITE', scope: 'PAGE_ONLY' | 'SUBTREE') {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(sharedPageId, outsider.email, permission, scope);
  }

  async function workspaceOf(documentId: string): Promise<string> {
    const row = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    return row.workspaceId;
  }

  it('keeps a recipient from carrying a shared page into a workspace of their own', async () => {
    for (const scope of ['PAGE_ONLY', 'SUBTREE'] as const) {
      await prisma.documentShare.deleteMany({ where: { workspaceId } });
      await grant('WRITE', scope);
      await expect(
        documents.move({
          documentId: sharedPageId,
          userId: outsiderId,
          request: { parentId: null, workspaceId: ownWorkspaceId },
          correlationId,
        }),
      ).rejects.toBeInstanceOf(AuthorizationError);
      expect(await workspaceOf(sharedPageId)).toBe(workspaceId);
      expect(await workspaceOf(childPageId)).toBe(workspaceId);
    }
  });

  it('lets a member carry a page into another workspace of theirs', async () => {
    const target = await prisma.workspace.create({
      data: {
        name: `Shares target ${Date.now().toString(36)}`,
        slug: `shares-target-${Date.now().toString(36)}`,
        members: { create: { userId: ownerId, role: 'OWNER' } },
      },
    });
    const wanderer = await createPage('Wandert aus', secretPageId);
    try {
      await documents.move({
        documentId: wanderer,
        userId: ownerId,
        request: { parentId: null, workspaceId: target.id },
        correlationId,
      });
      expect(await workspaceOf(wanderer)).toBe(target.id);
    } finally {
      await prisma.document.deleteMany({ where: { id: wanderer } });
      await prisma.workspace.deleteMany({ where: { id: target.id } });
    }
  });

  it('lets a SUBTREE recipient rearrange their branch, and nothing beyond it', async () => {
    await grant('WRITE', 'SUBTREE');
    const moved = await documents.move({
      documentId: branchB,
      userId: outsiderId,
      request: { parentId: branchA },
      correlationId,
    });
    expect(moved.parentId).toBe(branchA);

    // Out of the branch, under a page the recipient cannot see: the same
    // answer as for a page that does not exist.
    await expect(
      documents.move({
        documentId: branchB,
        userId: outsiderId,
        request: { parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      documents.move({
        documentId: branchB,
        userId: outsiderId,
        request: { parentId: 'does-not-exist' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    // The top of the workspace is the workspace's.
    await expect(
      documents.move({
        documentId: branchB,
        userId: outsiderId,
        request: { parentId: null },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: branchB } })).parentId).toBe(
      branchA,
    );

    await documents.move({
      documentId: branchB,
      userId: ownerId,
      request: { parentId: childPageId },
      correlationId,
    });
  });

  it('keeps a recipient from moving a page under one they may only read', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(branchA, outsider.email, 'WRITE', 'SUBTREE');
    await shareWith(secretPageId, outsider.email, 'READ', 'SUBTREE');
    await expect(
      documents.move({
        documentId: branchA,
        userId: outsiderId,
        request: { parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: branchA } })).parentId).toBe(
      childPageId,
    );
  });

  it('keeps a PAGE_ONLY recipient from moving the page with the pages below it', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    await shareWith(childPageId, outsider.email, 'WRITE', 'PAGE_ONLY');
    await shareWith(secretPageId, outsider.email, 'WRITE', 'SUBTREE');
    await expect(
      documents.move({
        documentId: childPageId,
        userId: outsiderId,
        request: { parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(await access.findDocumentContext(branchA, outsiderId)).toBeNull();
  });

  it('keeps a confined credential from moving a page whose branch it does not reach', async () => {
    restriction = {
      tokenId: 'test-token',
      declared: true,
      scopes: [
        { documentId: childPageId, scope: 'PAGE_ONLY' },
        { documentId: secretPageId, scope: 'SUBTREE' },
      ],
    };
    await expect(
      documents.move({
        documentId: childPageId,
        userId: ownerId,
        request: { parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    restriction = null;
    expect((await prisma.document.findUniqueOrThrow({ where: { id: childPageId } })).parentId).toBe(
      sharedPageId,
    );
  });

  it('keeps a confined credential inside its branch', async () => {
    restriction = {
      tokenId: 'test-token',
      declared: true,
      scopes: [{ documentId: sharedPageId, scope: 'SUBTREE' }],
    };
    await expect(
      documents.move({
        documentId: branchB,
        userId: ownerId,
        request: { parentId: secretPageId },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      documents.move({
        documentId: branchB,
        userId: ownerId,
        request: { parentId: null },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    const inside = await documents.move({
      documentId: branchB,
      userId: ownerId,
      request: { parentId: branchA },
      correlationId,
    });
    expect(inside.parentId).toBe(branchA);
    restriction = null;
    await documents.move({
      documentId: branchB,
      userId: ownerId,
      request: { parentId: childPageId },
      correlationId,
    });
  });
});

/**
 * What a page would inherit is the workspace's business (issue #420), the
 * same as who holds the page itself: a recipient hears nothing, and a
 * confined credential hears only about the pages it reaches.
 */
describe('the grants a move target would hand on', () => {
  it('tells a recipient nothing about the grants around their page', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const stranger = await prisma.user.findUniqueOrThrow({ where: { id: strangerId } });
    await shareWith(sectionId, stranger.email, 'READ', 'SUBTREE');
    await shareWith(sharedPageId, outsider.email, 'WRITE', 'SUBTREE');

    const asRecipient = await shares.inheritedAt(childPageId, outsiderId);
    expect(asRecipient).toEqual({ shares: [], inherited: [] });

    const asOwner = await shares.inheritedAt(childPageId, ownerId);
    expect(asOwner.inherited.map((entry) => entry.documentId).sort()).toEqual(
      [sectionId, sharedPageId].sort(),
    );
  });

  it('names only the grants inside the branch a confined credential reaches', async () => {
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const stranger = await prisma.user.findUniqueOrThrow({ where: { id: strangerId } });
    await shareWith(sectionId, stranger.email, 'READ', 'SUBTREE');
    await shareWith(sharedPageId, outsider.email, 'WRITE', 'SUBTREE');
    restriction = {
      tokenId: 'test-token',
      declared: true,
      scopes: [{ documentId: sharedPageId, scope: 'SUBTREE' }],
    };

    const inherited = await shares.inheritedAt(childPageId, ownerId);
    expect(inherited.inherited.map((entry) => entry.documentId)).toEqual([sharedPageId]);
    const listed = await shares.list(childPageId, ownerId);
    expect(listed.inherited.map((entry) => entry.documentId)).toEqual([sharedPageId]);
  });
});

/**
 * A grant goes where its page goes (issue #421).
 *
 * Moving a page into another workspace takes every grant on it and on the
 * pages below it along, links and personal grants alike, so the listings name
 * the workspace the page is in now: its admins see the link and can withdraw
 * it, and the workspace it left lists nothing it no longer holds. The listings
 * read the page's workspace rather than the grant's copy, so a grant written
 * before the move took them along is listed where its page is, and the data
 * migration brings such a grant's copy into line.
 */
describe('a grant goes where its page goes', () => {
  const link = {
    kind: 'PUBLIC_LINK',
    permission: 'READ',
    scope: 'SUBTREE',
    expiresInDays: null,
  } as const;
  let targetWorkspaceId: string;
  let targetName: string;

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    targetName = `Shares moved here ${suffix}`;
    const target = await prisma.workspace.create({
      data: {
        name: targetName,
        slug: `shares-moved-${suffix}`,
        members: { create: { userId: ownerId, role: 'OWNER' } },
      },
    });
    targetWorkspaceId = target.id;
  });

  afterAll(async () => {
    await prisma.documentShare.deleteMany({ where: { workspaceId: targetWorkspaceId } });
    await prisma.document.deleteMany({ where: { workspaceId: targetWorkspaceId } });
    await prisma.workspace.deleteMany({ where: { id: targetWorkspaceId } });
  });

  async function grantsOn(documentIds: readonly string[]): Promise<string[]> {
    const rows = await prisma.documentShare.findMany({
      where: { documentId: { in: [...documentIds] } },
      select: { workspaceId: true },
    });
    return rows.map((row) => row.workspaceId);
  }

  it('takes every grant on the moved pages into the new workspace', async () => {
    const root = await createPage('Zieht um');
    const below = await createPage('Zieht mit', root);
    const outsider = await prisma.user.findUniqueOrThrow({ where: { id: outsiderId } });
    const created = await shares.create({
      documentId: root,
      userId: ownerId,
      request: link,
      correlationId,
    });
    const token = created.share.token ?? '';
    await shareWith(below, outsider.email, 'READ', 'PAGE_ONLY');
    const withdrawn = await shareWith(root, outsider.email, 'READ', 'PAGE_ONLY');
    await shares.revoke({ shareId: withdrawn, userId: ownerId, correlationId });

    await documents.move({
      documentId: root,
      userId: ownerId,
      request: { parentId: null, workspaceId: targetWorkspaceId },
      correlationId,
    });

    expect(await grantsOn([root, below])).toEqual([
      targetWorkspaceId,
      targetWorkspaceId,
      targetWorkspaceId,
    ]);
    const here = await shares.listOutgoing(targetWorkspaceId, ownerId);
    expect(here.shares.map((share) => share.documentId).sort()).toEqual([root, root, below].sort());
    expect(here.shares.every((share) => share.workspaceId === targetWorkspaceId)).toBe(true);
    // The admin of the page's new workspace sees the link's address.
    expect(here.shares.find((share) => share.kind === 'PUBLIC_LINK')?.token).toBe(token);
    const left = await shares.listOutgoing(workspaceId, ownerId);
    expect(left.shares.filter((share) => [root, below].includes(share.documentId))).toEqual([]);

    const mine = await shares.listMine(ownerId);
    const moved = mine.shares.filter((share) => [root, below].includes(share.documentId));
    expect(moved.map((share) => share.workspaceName)).toEqual([targetName, targetName, targetName]);
    const incoming = await shares.listIncoming(outsiderId);
    expect(incoming.shares.find((share) => share.document.id === below)?.workspaceName).toBe(
      targetName,
    );
    const page = await publicShares.read(token);
    expect(page.page.workspaceName).toBe(targetName);
  });

  it('lists a grant whose copy of the workspace was left behind where its page is, and the migration repairs it', async () => {
    const root = await createPage('Schon früher umgezogen');
    const created = await shares.create({
      documentId: root,
      userId: ownerId,
      request: link,
      correlationId,
    });
    await documents.move({
      documentId: root,
      userId: ownerId,
      request: { parentId: null, workspaceId: targetWorkspaceId },
      correlationId,
    });
    // The state a move left behind before it took its grants along.
    await prisma.documentShare.update({
      where: { id: created.share.id },
      data: { workspaceId },
    });

    const here = await shares.listOutgoing(targetWorkspaceId, ownerId);
    expect(here.shares.map((share) => share.id)).toContain(created.share.id);
    const left = await shares.listOutgoing(workspaceId, ownerId);
    expect(left.shares.map((share) => share.id)).not.toContain(created.share.id);

    const migration = readFileSync(
      join(
        __dirname,
        '../../../../packages/database/prisma/migrations',
        '20270110010000_document_share_follows_its_page/migration.sql',
      ),
      'utf8',
    );
    expect(await prisma.$executeRawUnsafe(migration)).toBeGreaterThanOrEqual(1);
    expect(await grantsOn([root])).toEqual([targetWorkspaceId]);
    // Idempotent: nothing is left for a second run to change.
    expect(await prisma.$executeRawUnsafe(migration)).toBe(0);
  });
});
