import { Inject, Injectable } from '@nestjs/common';

import { type StorageUsageFigures, type StorageUsageResponse } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { PRISMA } from '../platform/platform-tokens';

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
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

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
        where: { deletedAt: null },
        // `previewKey` counts the rows that have one: a count over a column
        // skips its nulls.
        _count: { _all: true, previewKey: true },
        _sum: { byteSize: true, previewByteSize: true },
      }),
    ]);

    const byWorkspace = new Map(groups.map((group) => [group.workspaceId, group]));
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
      };
    });
    rows.sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name));

    const sum = (pick: (row: (typeof rows)[number]) => StorageUsageFigures) => ({
      count: rows.reduce((total, row) => total + pick(row).count, 0),
      bytes: rows.reduce((total, row) => total + pick(row).bytes, 0),
    });
    const files = sum((row) => row.files);
    const previews = sum((row) => row.previews);
    return {
      workspaces: rows,
      total: { files, previews, totalBytes: files.bytes + previews.bytes },
    };
  }
}
