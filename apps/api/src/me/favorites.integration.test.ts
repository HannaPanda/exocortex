import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';

import { FavoritesService } from './favorites.service';

/**
 * Favourite pages against the real database (issue #309).
 *
 * What matters is what a favourite does not do: hand over a page the person
 * can no longer read, or show one from the trash. Both are decided on read,
 * so the row survives and comes back with the access.
 */
loadDotEnv();

let prisma: PrismaClient;
let favorites: FavoritesService;

let ownerId: string;
let guestId: string;
let homeId: string;
let foreignId: string;
let ownPageId: string;
let secondPageId: string;
let sharedPageId: string;
let hiddenPageId: string;
let shareId: string;

async function page(workspaceId: string, createdById: string, title: string): Promise<string> {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title,
      type: 'PAGE',
      orderKey: generateOrderKey(null, null),
      createdById,
      updatedById: createdById,
    },
  });
  return row.id;
}

const titles = async (userId: string): Promise<string[]> =>
  (await favorites.list(userId)).favorites.map((entry) => entry.document.title);

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  favorites = new FavoritesService(prisma, new WorkspaceAccessService(prisma));

  const suffix = Date.now().toString(36);
  ownerId = (
    await prisma.user.create({
      data: { email: `fav-owner-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
    })
  ).id;
  guestId = (
    await prisma.user.create({
      data: { email: `fav-guest-${suffix}@exocortex.test`, name: 'Gast', emailVerified: true },
    })
  ).id;
  homeId = (
    await prisma.workspace.create({
      data: {
        name: `Fav home ${suffix}`,
        slug: `fav-home-${suffix}`,
        members: { create: { userId: guestId, role: 'OWNER' } },
      },
    })
  ).id;
  foreignId = (
    await prisma.workspace.create({
      data: {
        name: `Fav foreign ${suffix}`,
        slug: `fav-foreign-${suffix}`,
        members: { create: { userId: ownerId, role: 'OWNER' } },
      },
    })
  ).id;

  ownPageId = await page(homeId, guestId, 'Eigene Seite');
  secondPageId = await page(homeId, guestId, 'Zweite Seite');
  sharedPageId = await page(foreignId, ownerId, 'Geteilte Seite');
  hiddenPageId = await page(foreignId, ownerId, 'Nicht geteilt');
  shareId = (
    await prisma.documentShare.create({
      data: {
        workspaceId: foreignId,
        documentId: sharedPageId,
        kind: 'USER',
        granteeId: guestId,
        createdById: ownerId,
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [homeId, foreignId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, guestId] } } });
  await prisma.$disconnect();
});

describe('favourites', () => {
  it('collects pages from every workspace the person can read, in the order added', async () => {
    await favorites.add(ownPageId, guestId);
    const shared = await favorites.add(sharedPageId, guestId);
    await favorites.add(secondPageId, guestId);

    expect(shared.favorite.access).toBe('share');
    expect(await titles(guestId)).toEqual(['Eigene Seite', 'Geteilte Seite', 'Zweite Seite']);
    // Adding twice keeps the place.
    await favorites.add(ownPageId, guestId);
    expect(await titles(guestId)).toEqual(['Eigene Seite', 'Geteilte Seite', 'Zweite Seite']);
  });

  it('belongs to the person: nobody else sees it', async () => {
    expect(await titles(ownerId)).toEqual([]);
  });

  it('refuses a page the person cannot read', async () => {
    await expect(favorites.add(hiddenPageId, guestId)).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('reorders by neighbour', async () => {
    await favorites.reorder(secondPageId, guestId, { beforeDocumentId: ownPageId });
    expect(await titles(guestId)).toEqual(['Zweite Seite', 'Eigene Seite', 'Geteilte Seite']);
    await favorites.reorder(secondPageId, guestId, { afterDocumentId: sharedPageId });
    expect(await titles(guestId)).toEqual(['Eigene Seite', 'Geteilte Seite', 'Zweite Seite']);
  });

  it('hides a page whose grant was withdrawn, and shows it again when it returns', async () => {
    await prisma.documentShare.update({ where: { id: shareId }, data: { revokedAt: new Date() } });
    expect(await titles(guestId)).toEqual(['Eigene Seite', 'Zweite Seite']);

    await prisma.documentShare.update({ where: { id: shareId }, data: { revokedAt: null } });
    expect(await titles(guestId)).toEqual(['Eigene Seite', 'Geteilte Seite', 'Zweite Seite']);
  });

  it('hides a page in the trash', async () => {
    await prisma.document.update({ where: { id: ownPageId }, data: { archivedAt: new Date() } });
    expect(await titles(guestId)).toEqual(['Geteilte Seite', 'Zweite Seite']);
    await prisma.document.update({ where: { id: ownPageId }, data: { archivedAt: null } });
  });

  it('removes without needing access to the page', async () => {
    await prisma.documentShare.update({ where: { id: shareId }, data: { revokedAt: new Date() } });
    expect(await favorites.remove(sharedPageId, guestId)).toEqual({ removed: true });
    expect(await favorites.remove(sharedPageId, guestId)).toEqual({ removed: false });
  });
});
