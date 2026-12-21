import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  applyWorkspaceOverviewLayoutPatch,
  combineOverviewLayout,
  type CreateOverviewPinRequest,
  type CreateOverviewPinResponse,
  defaultOverviewPinSize,
  isOverviewPinKey,
  MAX_OVERVIEW_PINS,
  normalizeOverviewLayout,
  overviewBlockSchema,
  type OverviewBlockSize,
  overviewBlockSizeSchema,
  overviewLayoutPatchKeys,
  overviewLayoutWithUpcoming,
  type OverviewPin,
  overviewPinKey,
  type OverviewPinPlacement,
  type OverviewPinTarget,
  overviewPinTargetKey,
  type RemoveOverviewPinResponse,
  splitOverviewLayout,
  type StartPageEntry,
  storableOverviewLayout,
  type WorkspaceOverviewLayout,
  type WorkspaceOverviewLayoutPatch,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform.module';

type Tx = Prisma.TransactionClient;

interface PinRow {
  id: string;
  kind: 'DATABASE_VIEW' | 'SAVED_QUERY' | 'PAGE';
  documentId: string | null;
  viewId: string | null;
  savedQueryId: string | null;
  blockId: string | null;
  size: string;
  hidden: boolean;
  anchor: string | null;
  position: number;
  createdAt: Date;
}

const PIN_SELECT = {
  id: true,
  kind: true,
  documentId: true,
  viewId: true,
  savedQueryId: true,
  blockId: true,
  size: true,
  hidden: true,
  anchor: true,
  position: true,
  createdAt: true,
} as const;

/** What a target resolves to for one reader; null when it is out of reach. */
interface Resolved {
  title: string;
  detail: string | null;
  viewType: OverviewPin['viewType'];
  icon: string | null;
  iconColor: string | null;
}

/**
 * The boxes a person pins to a workspace's start page (issue #432).
 *
 * A pin is a reference and never a permission. Every read resolves each
 * target again as the reader, through the same `findDocumentContext` that
 * answers the page itself, so a lost membership, a withdrawn grant, a
 * credential confined to another branch, a page in the trash, a deleted view
 * and a target that moved to another workspace all read alike: the box is
 * `available: false` and names nothing. Removing a box needs no access to its
 * target, so a box that went dark can always be taken away.
 *
 * The arrangement is one row of boxes per workspace, the account's fixed
 * boxes (`User.overviewLayout`, issue #375) with this workspace's pins among
 * them; `combineOverviewLayout` and `splitOverviewLayout` in the contracts
 * turn the stored halves into that row and back. Every change locks the
 * account's row, so two quick moves from the browser cannot interleave.
 */
@Injectable()
export class OverviewPinsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async layout(workspaceId: string, userId: string): Promise<WorkspaceOverviewLayout> {
    const scope = await this.access.requireScopedRole(workspaceId, userId);
    return this.read(this.prisma, workspaceId, userId, scope.documentIds !== null);
  }

  async change(
    workspaceId: string,
    userId: string,
    patch: WorkspaceOverviewLayoutPatch,
  ): Promise<WorkspaceOverviewLayout> {
    const scope = await this.access.requireScopedRole(workspaceId, userId);
    await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, userId);
      const { entries, width, pins } = await this.loadRow(tx, workspaceId, userId);
      const known = new Set<string>(entries.map((entry) => entry.block));
      const unknown = overviewLayoutPatchKeys(patch).find((key) => !known.has(key));
      if (unknown !== undefined) {
        throw AppError.notFound(`The box ${unknown} on this start page`);
      }
      const next = applyWorkspaceOverviewLayoutPatch(entries, patch);
      await this.store(tx, userId, patch.width ?? width, next, pins);
    });
    return this.read(this.prisma, workspaceId, userId, scope.documentIds !== null);
  }

  /** Idempotent: a target that is pinned already keeps its box and its place. */
  async pin(
    workspaceId: string,
    userId: string,
    request: CreateOverviewPinRequest,
  ): Promise<CreateOverviewPinResponse> {
    const scope = await this.access.requireScopedRole(workspaceId, userId);
    const confined = scope.documentIds !== null;
    const target = request.target;
    const resolved = await this.resolve(workspaceId, userId, target, confined);
    if (resolved === null) {
      // One answer for "gone", "in the trash", "elsewhere" and "not yours".
      throw AppError.notFound('The thing to pin');
    }

    const targetKey = overviewPinTargetKey(target);
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, userId);
      const existing = await tx.overviewPin.findUnique({
        where: { userId_workspaceId_targetKey: { userId, workspaceId, targetKey } },
        select: { id: true },
      });
      if (existing !== null) return { id: existing.id, created: false };

      const count = await tx.overviewPin.count({ where: { userId, workspaceId } });
      if (count >= MAX_OVERVIEW_PINS) {
        throw AppError.conflict(`At most ${MAX_OVERVIEW_PINS} boxes can be pinned to a start page`);
      }
      const { entries } = await this.loadRow(tx, workspaceId, userId);
      const lastFixed = [...entries].reverse().find((entry) => !isOverviewPinKey(entry.block));
      const created = await tx.overviewPin.create({
        data: {
          userId,
          workspaceId,
          ...targetColumns(target),
          targetKey,
          size: request.size ?? defaultOverviewPinSize(target),
          hidden: false,
          // At the end of the row: after the last fixed box, behind every
          // box that is there already.
          anchor: lastFixed?.block ?? null,
          position: entries.length,
        },
        select: { id: true },
      });
      return { id: created.id, created: true };
    });

    const layout = await this.read(this.prisma, workspaceId, userId, confined);
    const pin = layout.pins.find((entry) => entry.id === result.id);
    if (pin === undefined) throw AppError.internal('The pinned box was not read back');
    return { pin, created: result.created, layout };
  }

  /**
   * Removing asks nothing about the target: the box is the person's own, and
   * one whose target they can no longer read must still go.
   */
  async unpin(
    workspaceId: string,
    userId: string,
    pinId: string,
  ): Promise<RemoveOverviewPinResponse> {
    const scope = await this.access.requireScopedRole(workspaceId, userId);
    const { count } = await this.prisma.overviewPin.deleteMany({
      where: { id: pinId, userId, workspaceId },
    });
    const layout = await this.read(this.prisma, workspaceId, userId, scope.documentIds !== null);
    return { removed: count > 0, layout };
  }

  // -- reading ---------------------------------------------------------------

  private async read(
    client: PrismaClient | Tx,
    workspaceId: string,
    userId: string,
    confined: boolean,
  ): Promise<WorkspaceOverviewLayout> {
    const { entries, width, rows } = await this.loadRow(client, workspaceId, userId);
    // Side by side rather than one after another: a start page holds at
    // most MAX_OVERVIEW_PINS boxes, and every arranging step reads them all.
    const resolved = await Promise.all(
      rows.map((row) => this.resolve(workspaceId, userId, targetOf(row), confined)),
    );
    const pins: OverviewPin[] = rows.map((row, index) => {
      const target = targetOf(row);
      const found = resolved[index] ?? null;
      return {
        id: row.id,
        key: overviewPinKey(row.id),
        target,
        available: found !== null,
        title: found?.title ?? null,
        detail: found?.detail ?? null,
        viewType: found?.viewType ?? null,
        icon: found?.icon ?? null,
        iconColor: found?.iconColor ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
    return { workspaceId, width, blocks: entries, pins };
  }

  /**
   * The target as this reader may see it, or null. Asked of the same
   * functions that answer the target's own routes, so the box never shows
   * more than opening the target would.
   */
  private async resolve(
    workspaceId: string,
    userId: string,
    target: OverviewPinTarget,
    confined: boolean,
  ): Promise<Resolved | null> {
    switch (target.kind) {
      case 'database_view': {
        const document = await this.readablePage(workspaceId, userId, target.databaseId);
        if (document?.type !== 'COLLECTION') return null;
        const view = await this.prisma.databaseView.findFirst({
          where: { id: target.viewId, documentId: target.databaseId },
          select: { name: true, type: true },
        });
        if (view === null) return null;
        return {
          title: document.title,
          detail: view.name,
          viewType: view.type,
          icon: document.icon,
          iconColor: document.iconColor,
        };
      }
      case 'saved_query': {
        // A saved query answers to the workspace's members, and refuses a
        // credential confined to pages (its routes ask `requireRole`).
        if (confined) return null;
        const query = await this.prisma.savedQuery.findUnique({
          where: { id: target.savedQueryId },
          select: { workspaceId: true, name: true, icon: true, iconColor: true },
        });
        if (query?.workspaceId !== workspaceId) return null;
        return {
          title: query.name,
          detail: null,
          viewType: null,
          icon: query.icon,
          iconColor: query.iconColor,
        };
      }
      case 'page': {
        const document = await this.readablePage(workspaceId, userId, target.documentId);
        if (document?.type !== 'PAGE') return null;
        return {
          title: document.title,
          detail: null,
          viewType: null,
          icon: document.icon,
          iconColor: document.iconColor,
        };
      }
    }
  }

  private async readablePage(
    workspaceId: string,
    userId: string,
    documentId: string,
  ): Promise<{
    title: string;
    type: string;
    icon: string | null;
    iconColor: string | null;
  } | null> {
    const context = await this.access.findDocumentContext(documentId, userId);
    if (context === null) return null;
    if (context.workspaceId !== workspaceId || context.document.archivedAt !== null) return null;
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { title: true, type: true, icon: true, iconColor: true },
    });
    return document;
  }

  // -- the row of boxes ------------------------------------------------------

  private async loadRow(
    client: PrismaClient | Tx,
    workspaceId: string,
    userId: string,
  ): Promise<{
    entries: StartPageEntry[];
    width: WorkspaceOverviewLayout['width'];
    rows: PinRow[];
    pins: OverviewPinPlacement[];
  }> {
    const user = await client.user.findUnique({
      where: { id: userId },
      select: { overviewLayout: true, overviewUpcoming: true },
    });
    if (user === null) {
      throw AppError.unauthenticated('Session references a user that no longer exists');
    }
    const layout = overviewLayoutWithUpcoming(
      normalizeOverviewLayout(user.overviewLayout),
      user.overviewUpcoming,
    );
    const rows = await client.overviewPin.findMany({
      where: { userId, workspaceId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: PIN_SELECT,
    });
    const pins = rows.map(placementOf);
    const entries = combineOverviewLayout(layout, pins);
    // The rows in the order they are drawn, so every reader lists them alike.
    const drawn = new Map(entries.map((entry, index) => [entry.block, index]));
    rows.sort(
      (a, b) => (drawn.get(overviewPinKey(a.id)) ?? 0) - (drawn.get(overviewPinKey(b.id)) ?? 0),
    );
    return { entries, width: layout.width, rows, pins };
  }

  private async store(
    tx: Tx,
    userId: string,
    width: WorkspaceOverviewLayout['width'],
    entries: readonly StartPageEntry[],
    before: readonly OverviewPinPlacement[],
  ): Promise<void> {
    const split = splitOverviewLayout(width, entries);
    const stored = storableOverviewLayout(split.layout);
    await tx.user.update({
      where: { id: userId },
      data: {
        overviewLayout: stored.overviewLayout,
        overviewUpcoming: stored.overviewUpcoming,
      },
    });
    const previous = new Map(before.map((pin) => [pin.key, pin]));
    for (const pin of split.pins) {
      const old = previous.get(pin.key);
      if (
        old !== undefined &&
        old.anchor === pin.anchor &&
        old.position === pin.position &&
        old.size === pin.size &&
        old.hidden === pin.hidden
      ) {
        continue;
      }
      await tx.overviewPin.update({
        where: { id: pin.key.slice('pin:'.length) },
        data: { anchor: pin.anchor, position: pin.position, size: pin.size, hidden: pin.hidden },
      });
    }
  }

  private async lockAccount(tx: Tx, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "user" WHERE "id" = ${userId} FOR UPDATE`;
  }
}

function sizeOf(value: string): OverviewBlockSize {
  const parsed = overviewBlockSizeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'medium';
}

function placementOf(row: PinRow): OverviewPinPlacement {
  const anchor = overviewBlockSchema.safeParse(row.anchor);
  return {
    key: overviewPinKey(row.id),
    anchor: anchor.success ? anchor.data : null,
    position: row.position,
    size: sizeOf(row.size),
    hidden: row.hidden,
  };
}

function targetOf(row: PinRow): OverviewPinTarget {
  switch (row.kind) {
    case 'DATABASE_VIEW':
      return { kind: 'database_view', databaseId: row.documentId ?? '', viewId: row.viewId ?? '' };
    case 'SAVED_QUERY':
      return { kind: 'saved_query', savedQueryId: row.savedQueryId ?? '' };
    case 'PAGE':
      return { kind: 'page', documentId: row.documentId ?? '', blockId: row.blockId };
  }
}

function targetColumns(target: OverviewPinTarget): {
  kind: PinRow['kind'];
  documentId: string | null;
  viewId: string | null;
  savedQueryId: string | null;
  blockId: string | null;
} {
  switch (target.kind) {
    case 'database_view':
      return {
        kind: 'DATABASE_VIEW',
        documentId: target.databaseId,
        viewId: target.viewId,
        savedQueryId: null,
        blockId: null,
      };
    case 'saved_query':
      return {
        kind: 'SAVED_QUERY',
        documentId: null,
        viewId: null,
        savedQueryId: target.savedQueryId,
        blockId: null,
      };
    case 'page':
      return {
        kind: 'PAGE',
        documentId: target.documentId,
        viewId: null,
        savedQueryId: null,
        blockId: target.blockId,
      };
  }
}
