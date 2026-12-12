import {
  type AiWriteMode,
  type AutonomousPage,
  autonomyBlockedBy,
  MAX_AUTONOMOUS_NEW_PAGES_PER_RUN,
  type Settings,
  strictestWriteMode,
  type WorkItemAutonomy,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

/** The columns the grant's description reads. */
export interface AutonomyRow {
  workspaceId: string;
  autonomousPageIds: string[];
  autonomousSubtreeIds: string[];
  autonomyGrantedById: string | null;
  autonomyGrantedAt: Date | null;
  writeMode: 'READ_ONLY' | 'PROPOSE' | 'DIRECT' | null;
  /** The write mode of the profile the item's runs use, its own or the default. */
  profileWriteMode: 'READ_ONLY' | 'PROPOSE' | 'DIRECT' | null;
}

function lower(mode: AutonomyRow['writeMode']): AiWriteMode | null {
  return mode === null ? null : (mode.toLowerCase() as AiWriteMode);
}

/**
 * The grant as a reader sees it (issue #208, ADR-118): the pages and the
 * subtrees (issue #397) by title,
 * who granted them, and what would still keep a run from using them. Pages
 * that are gone or archived are named without a title, because the person
 * has to see what to remove.
 */
export async function describeAutonomy(
  prisma: PrismaClient,
  settings: Pick<
    Settings,
    | 'ai.writeMode'
    | 'ai.untrustedContentPolicy'
    | 'ai.mutatingToolsEnabled'
    | 'ai.toolsEnabled'
    | 'ai.autonomyReview'
  >,
  row: AutonomyRow,
): Promise<WorkItemAutonomy> {
  const ids = [...row.autonomousPageIds, ...row.autonomousSubtreeIds];
  const [pages, grantedBy] = await Promise.all([
    ids.length === 0
      ? []
      : prisma.document.findMany({
          where: { id: { in: ids }, workspaceId: row.workspaceId, archivedAt: null },
          select: { id: true, title: true },
        }),
    row.autonomyGrantedById === null
      ? null
      : prisma.user.findUnique({
          where: { id: row.autonomyGrantedById },
          select: { id: true, name: true },
        }),
  ]);
  const titles = new Map(pages.map((page) => [page.id, page.title]));
  const named = (list: readonly string[]): AutonomousPage[] =>
    list.map((id) => ({ id, title: titles.get(id) ?? null }));
  return {
    mode: ids.length === 0 ? 'strict' : 'scoped',
    pages: named(row.autonomousPageIds),
    subtrees: named(row.autonomousSubtreeIds),
    newPagesPerRun: MAX_AUTONOMOUS_NEW_PAGES_PER_RUN,
    grantedBy,
    grantedAt: row.autonomyGrantedAt?.toISOString() ?? null,
    blockedBy: autonomyBlockedBy({
      writeMode: strictestWriteMode(
        settings['ai.writeMode'],
        lower(row.writeMode),
        lower(row.profileWriteMode),
      ),
      policy: settings['ai.untrustedContentPolicy'],
      mutatingToolsEnabled: settings['ai.mutatingToolsEnabled'],
      toolsEnabled: settings['ai.toolsEnabled'],
    }),
    review: settings['ai.autonomyReview'],
  };
}
