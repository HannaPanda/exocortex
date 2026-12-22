import { Inject, Injectable } from '@nestjs/common';

import {
  type StorageUsageFigures,
  type StorageUsageResponse,
  type UpdateStorageLimitRequest,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { OCCUPIES_STORAGE } from '../attachments/storage-quota';
import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

const LIMIT_KEY = 'attachments.workspaceStorageLimitBytes';

/** A stored limit as the answer names it: 0 is none. */
function limitOrNull(bytes: number): number | null {
  return bytes === 0 ? null : bytes;
}

/**
 * The object storage each workspace occupies (issue #272, step 1b), for the
 * deployment's admins: the ground a later share of the cost (#262) and a
 * per-workspace limit stand on.
 *
 * One grouped aggregate over the live attachment rows, never a listing of
 * the bucket: the rows name exactly the objects that exist (a delete removes
 * both objects right away), and asking the storage would cost a request per
 * thousand objects and say nothing about which workspace one belongs to.
 */
@Injectable()
export class StorageUsageService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly settings: SettingsService,
  ) {}

  async usage(): Promise<StorageUsageResponse> {
    const [workspaces, groups] = await Promise.all([
      this.prisma.workspace.findMany({
        select: {
          id: true,
          name: true,
          isMemory: true,
          archivedAt: true,
          members: {
            where: { role: 'OWNER' },
            select: { userId: true, user: { select: { name: true } } },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      this.prisma.attachment.groupBy({
        by: ['workspaceId'],
        where: OCCUPIES_STORAGE,
        // `previewKey` counts the rows that have one: a count over a column
        // skips its nulls.
        _count: { _all: true, previewKey: true },
        _sum: { byteSize: true, previewByteSize: true },
      }),
    ]);

    const byWorkspace = new Map(groups.map((group) => [group.workspaceId, group]));
    // The limit each workspace resolves to (issue #272, step 1c): one cached
    // resolution per workspace, the same the uploads ask.
    const limits = new Map(
      await Promise.all(
        workspaces.map(async (workspace) => {
          const resolved = await this.settings.forWorkspace(workspace.id);
          return [
            workspace.id,
            {
              limitBytes: limitOrNull(resolved.settings[LIMIT_KEY]),
              ownLimit: resolved.overriddenKeys.includes(LIMIT_KEY),
            },
          ] as const;
        }),
      ),
    );
    const rows = workspaces.map((workspace) => {
      const group = byWorkspace.get(workspace.id);
      const files: StorageUsageFigures = {
        count: group?._count._all ?? 0,
        bytes: group?._sum.byteSize ?? 0,
      };
      const previews: StorageUsageFigures = {
        count: group?._count.previewKey ?? 0,
        bytes: group?._sum.previewByteSize ?? 0,
      };
      return {
        workspaceId: workspace.id,
        name: workspace.name,
        isMemory: workspace.isMemory,
        archived: workspace.archivedAt !== null,
        owners: workspace.members.map((member) => ({
          userId: member.userId,
          name: member.user.name,
        })),
        files,
        previews,
        totalBytes: files.bytes + previews.bytes,
        ...(limits.get(workspace.id) ?? { limitBytes: null, ownLimit: false }),
      };
    });
    rows.sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name));

    const sum = (pick: (row: (typeof rows)[number]) => StorageUsageFigures) => ({
      count: rows.reduce((total, row) => total + pick(row).count, 0),
      bytes: rows.reduce((total, row) => total + pick(row).bytes, 0),
    });
    const files = sum((row) => row.files);
    const previews = sum((row) => row.previews);
    const deployment = await this.settings.get();
    return {
      workspaces: rows,
      total: { files, previews, totalBytes: files.bytes + previews.bytes },
      deploymentLimitBytes: limitOrNull(deployment[LIMIT_KEY]),
    };
  }

  /**
   * Sets the deployment's limit or one workspace's own (issue #272, step 1c),
   * through the ordinary settings service: the same rows the settings forms
   * write, with the same audit entry and the same ceiling check, so a
   * workspace's limit above the deployment's is refused here too.
   */
  async setLimit(
    request: UpdateStorageLimitRequest,
    actorId: string,
  ): Promise<StorageUsageResponse> {
    if (request.workspaceId === undefined) {
      await this.settings.update({ patch: { [LIMIT_KEY]: request.limitBytes ?? 0 }, actorId });
    } else {
      const workspace = await this.prisma.workspace.findUnique({
        where: { id: request.workspaceId },
        select: { id: true },
      });
      if (workspace === null) throw AppError.notFound('Workspace');
      await this.settings.updateForWorkspace({
        workspaceId: workspace.id,
        patch:
          request.limitBytes === null
            ? { reset: [LIMIT_KEY] }
            : { [LIMIT_KEY]: request.limitBytes },
        actorId,
        // The admin route is the one way to this key (issue #272, step 1d):
        // the workspace's own settings refuse it, for its owner as well.
        heldBy: 'admin',
      });
    }
    return this.usage();
  }
}
