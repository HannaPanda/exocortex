import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import {
  type OverviewPinKey,
  type OverviewPinTarget,
  type StartPageEntryKey,
} from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';

import { OverviewPinsService } from './overview-pins.service';

/**
 * Boxes pinned to a workspace's start page, against the real database
 * (issue #432).
 *
 * What matters is what a box does not do: keep showing a target its reader
 * lost, a target that is gone, or a target in another workspace. All three
 * are decided on every read, so the row stays and only the answer changes.
 * And a box sits among the fixed boxes, which are arranged once for every
 * workspace.
 */
loadDotEnv();

let prisma: PrismaClient;
let pins: OverviewPinsService;

let readerId: string;
let otherId: string;
let homeId: string;
let secondId: string;
let foreignId: string;
let databaseId: string;
let viewId: string;
let secondViewId: string;
let pageId: string;
let queryId: string;
let foreignPageId: string;

async function document(
  workspaceId: string,
  createdById: string,
  title: string,
  type: 'PAGE' | 'COLLECTION' = 'PAGE',
): Promise<string> {
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title,
      type,
      orderKey: generateOrderKey(null, null),
      createdById,
      updatedById: createdById,
    },
  });
  return row.id;
}

async function view(collectionId: string, name: string): Promise<string> {
  const row = await prisma.databaseView.create({
    data: {
      documentId: collectionId,
      type: 'BOARD',
      name,
      orderKey: generateOrderKey(null, null),
    },
  });
  return row.id;
}

const keys = async (workspaceId: string, userId = readerId): Promise<StartPageEntryKey[]> =>
  (await pins.layout(workspaceId, userId)).blocks.map((entry) => entry.block);

async function pinKey(workspaceId: string, target: OverviewPinTarget): Promise<OverviewPinKey> {
  return (await pins.pin(workspaceId, readerId, { target })).pin.key;
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  pins = new OverviewPinsService(prisma, new WorkspaceAccessService(prisma));

  const suffix = Date.now().toString(36);
  readerId = (
    await prisma.user.create({
      data: { email: `pin-reader-${suffix}@exocortex.test`, name: 'Leserin', emailVerified: true },
    })
  ).id;
  otherId = (
    await prisma.user.create({
      data: { email: `pin-other-${suffix}@exocortex.test`, name: 'Andere', emailVerified: true },
    })
  ).id;
  const workspace = async (name: string, members: { userId: string; role: 'OWNER' | 'MEMBER' }[]) =>
    (
      await prisma.workspace.create({
        data: {
          name: `${name} ${suffix}`,
          slug: `${name.toLowerCase()}-${suffix}`,
          members: { create: members },
        },
      })
    ).id;
  homeId = await workspace('Pinhome', [
    { userId: otherId, role: 'OWNER' },
    { userId: readerId, role: 'MEMBER' },
  ]);
  secondId = await workspace('Pinsecond', [{ userId: readerId, role: 'OWNER' }]);
  foreignId = await workspace('Pinforeign', [{ userId: otherId, role: 'OWNER' }]);

  databaseId = await document(homeId, otherId, 'Aufgaben', 'COLLECTION');
  viewId = await view(databaseId, 'Board');
  secondViewId = await view(databaseId, 'Zweites Board');
  pageId = await document(homeId, otherId, 'Notizen');
  foreignPageId = await document(foreignId, otherId, 'Fremd');
  queryId = (
    await prisma.savedQuery.create({
      data: {
        workspaceId: homeId,
        name: 'Offene Punkte',
        definition: {},
        display: {},
        orderKey: generateOrderKey(null, null),
        createdById: otherId,
        updatedById: otherId,
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [homeId, secondId, foreignId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [readerId, otherId] } } });
  await prisma.$disconnect();
});

describe('pinned boxes on the start page', () => {
  it('pins a view, a saved query and a section, each once, at the end of the row', async () => {
    const board = await pins.pin(homeId, readerId, {
      target: { kind: 'database_view', databaseId, viewId },
    });
    expect(board.created).toBe(true);
    expect(board.pin).toMatchObject({
      available: true,
      title: 'Aufgaben',
      detail: 'Board',
      viewType: 'BOARD',
    });
    // The default size of a view is the whole row.
    expect(board.layout.blocks.at(-1)).toEqual({
      block: board.pin.key,
      size: 'full',
      hidden: false,
    });

    const again = await pins.pin(homeId, readerId, {
      target: { kind: 'database_view', databaseId, viewId },
    });
    expect(again.created).toBe(false);
    expect(again.pin.id).toBe(board.pin.id);

    const query = await pinKey(homeId, { kind: 'saved_query', savedQueryId: queryId });
    const section = await pinKey(homeId, {
      kind: 'page',
      documentId: pageId,
      blockId: 'abcdefgh12',
    });
    const row = await keys(homeId);
    expect(row.slice(-3)).toEqual([board.pin.key, query, section]);
    expect(row.slice(0, 6)).toEqual([
      'recent',
      'upcoming',
      'chats',
      'attention',
      'databases',
      'sections',
    ]);
  });

  it('orders pinned boxes together with the fixed ones', async () => {
    const before = await keys(homeId);
    const [board, query, section] = before.slice(-3) as [
      OverviewPinKey,
      OverviewPinKey,
      OverviewPinKey,
    ];

    await pins.change(homeId, readerId, { order: [section, 'chats', board] });
    expect((await keys(homeId)).slice(0, 3)).toEqual([section, 'chats', board]);

    // A fixed box moved elsewhere takes the pinned boxes behind it along,
    // and the fixed order is the account's in every workspace.
    await pins.change(homeId, readerId, { order: ['recent'] });
    const after = await keys(homeId);
    expect(after.indexOf(board)).toBe(after.indexOf('chats') + 1);
    expect(after[0]).toBe('recent');
    expect(after.indexOf(query)).toBeGreaterThan(after.indexOf('sections'));
    expect(await keys(secondId)).toEqual(after.filter((key) => !key.startsWith('pin:')));

    await pins.change(homeId, readerId, {
      blocks: [
        { block: query, size: 'small', hidden: true },
        { block: 'upcoming', hidden: true },
      ],
    });
    const changed = await pins.layout(homeId, readerId);
    expect(changed.blocks.find((entry) => entry.block === query)).toEqual({
      block: query,
      size: 'small',
      hidden: true,
    });
    const account = await prisma.user.findUniqueOrThrow({
      where: { id: readerId },
      select: { overviewUpcoming: true },
    });
    expect(account.overviewUpcoming).toBe(false);
    await pins.change(homeId, readerId, { blocks: [{ block: 'upcoming', hidden: false }] });
  });

  it('refuses a box this start page does not hold', async () => {
    await expect(
      pins.change(secondId, readerId, {
        order: [(await keys(homeId)).find((key) => key.startsWith('pin:')) as `pin:${string}`],
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('keeps the boxes of one workspace off the start page of another', async () => {
    const home = (await pins.layout(homeId, readerId)).pins;
    const second = await pins.layout(secondId, readerId);
    expect(second.pins).toEqual([]);

    // Removing through the wrong workspace removes nothing.
    const first = home[0];
    if (first === undefined) throw new Error('expected a pin');
    expect((await pins.unpin(secondId, readerId, first.id)).removed).toBe(false);
    expect((await pins.layout(homeId, readerId)).pins).toHaveLength(home.length);

    // Another person's start page has none of them.
    expect((await pins.layout(homeId, otherId)).pins).toEqual([]);
  });

  it('refuses a target in another workspace, or one the reader cannot read', async () => {
    await expect(
      pins.pin(homeId, readerId, {
        target: { kind: 'page', documentId: foreignPageId, blockId: null },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      pins.pin(secondId, readerId, {
        target: { kind: 'database_view', databaseId, viewId },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    // A view of another database is not this database's view.
    const elsewhere = await document(homeId, otherId, 'Andere Datenbank', 'COLLECTION');
    await expect(
      pins.pin(homeId, readerId, {
        target: { kind: 'database_view', databaseId: elsewhere, viewId },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('says "not available" for a deleted view, a page in the trash and a target moved away', async () => {
    const extra = await pins.pin(homeId, readerId, {
      target: { kind: 'database_view', databaseId, viewId: secondViewId },
    });
    await prisma.databaseView.delete({ where: { id: secondViewId } });
    await prisma.document.update({ where: { id: pageId }, data: { archivedAt: new Date() } });

    const gone = await pins.layout(homeId, readerId);
    const byKind = (kind: string, id: string) =>
      gone.pins.find((pin) => pin.target.kind === kind && JSON.stringify(pin.target).includes(id));
    expect(byKind('database_view', secondViewId)).toMatchObject({
      available: false,
      title: null,
      detail: null,
    });
    expect(byKind('page', pageId)).toMatchObject({ available: false, title: null });
    expect(byKind('database_view', viewId)?.available).toBe(true);

    // Moved into a workspace the reader is no member of.
    await prisma.savedQuery.update({ where: { id: queryId }, data: { workspaceId: foreignId } });
    expect(
      (await pins.layout(homeId, readerId)).pins.find((pin) => pin.target.kind === 'saved_query')
        ?.available,
    ).toBe(false);
    await prisma.savedQuery.update({ where: { id: queryId }, data: { workspaceId: homeId } });

    // A box that went dark can still be taken off.
    expect((await pins.unpin(homeId, readerId, extra.pin.id)).removed).toBe(true);
    await prisma.document.update({ where: { id: pageId }, data: { archivedAt: null } });
  });

  it('answers nothing once the reader lost the workspace, and everything once it is back', async () => {
    const membership = await prisma.workspaceMember.findFirstOrThrow({
      where: { workspaceId: homeId, userId: readerId },
    });
    await prisma.workspaceMember.delete({ where: { id: membership.id } });
    await expect(pins.layout(homeId, readerId)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(
      pins.pin(homeId, readerId, { target: { kind: 'saved_query', savedQueryId: queryId } }),
    ).rejects.toBeInstanceOf(AuthorizationError);

    await prisma.workspaceMember.create({
      data: { workspaceId: homeId, userId: readerId, role: 'MEMBER' },
    });
    const back = await pins.layout(homeId, readerId);
    expect(back.pins.every((pin) => pin.available)).toBe(true);
  });
});
