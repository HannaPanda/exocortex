import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  KNOWLEDGE_MAP_ACTIVITY_LIMIT,
  type KnowledgeMapActivityEvent,
  type KnowledgeMapActivityKind,
  type KnowledgeMapActivityResponse,
  type KnowledgeMapActor,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { PRISMA } from '../platform/platform.module';

/** The session id the worker announces for a run of the built-in assistant (`run-tools.ts`). */
const ASSISTANT_SESSION_PREFIX = 'ai-run-';

/**
 * A run lasts minutes, not days, so its events are found through the runs
 * started a little before the window rather than by scanning every event.
 */
const RUN_LEAD_MS = 24 * 60 * 60 * 1000;

interface ActivityRow {
  documentId: string;
  kind: string;
  actor: string;
  at: Date;
}

const KINDS = new Set<string>(['read', 'write', 'created']);
const ACTORS = new Set<string>(['person', 'assistant', 'agent']);

/** Narrows a raw row; a row of an unknown shape is dropped rather than guessed. */
export function toActivityEvent(row: ActivityRow): KnowledgeMapActivityEvent | null {
  if (!KINDS.has(row.kind) || !ACTORS.has(row.actor)) return null;
  return {
    documentId: row.documentId,
    kind: row.kind as KnowledgeMapActivityKind,
    actor: row.actor as KnowledgeMapActor,
    at: row.at.toISOString(),
  };
}

/**
 * The recent activity of a workspace, for the screensaver's time lapse on the
 * knowledge map (issue #191).
 *
 * A read model over what is already kept; it stores nothing of its own:
 *
 * - the built-in assistant's reads: its run timeline (`ai_run_event`,
 *   ADR-073), a tool call whose `subject` is a page and whose `target` is not
 *   (a call with a page target is a write and is in the journal below);
 * - every agent write, the assistant's included: the agent journal (ADR-022),
 *   the session announced as `ai-run-<id>` being the assistant's own;
 * - a person's typing: the edit checkpoints (`SCHEDULED` snapshots, written
 *   only for typing, issue #235) and the page's last typed change
 *   (`yjsUpdatedById`);
 * - a person's rename, move or restore: the audit log, minus whatever the
 *   journal already holds under the same correlation id;
 * - a new page: the page row, by a person unless the journal says an agent
 *   created it.
 *
 * An external agent's read is announced live (`agent.page.read`) and kept
 * nowhere, so it never appears here. That is deliberate: a table only for a
 * screensaver would be a log of what every agent read.
 *
 * Only pages on the map now are answered (not archived, in this workspace),
 * and only to somebody who may see the whole workspace, the same check as the
 * map itself: a credential confined to some pages is refused, because which
 * pages were busy around a branch is what a confinement withholds (ADR-044).
 * No name, no run, no session and no content leaves this method.
 */
@Injectable()
export class KnowledgeMapActivityService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async list(
    workspaceId: string,
    userId: string,
    hours: number,
    now = new Date(),
  ): Promise<KnowledgeMapActivityResponse> {
    await this.access.requireRole(workspaceId, userId);
    const since = new Date(now.getTime() - hours * 60 * 60 * 1000);
    const runsFrom = new Date(since.getTime() - RUN_LEAD_MS);
    const assistantSession = `${ASSISTANT_SESSION_PREFIX}%`;
    const limit = KNOWLEDGE_MAP_ACTIVITY_LIMIT + 1;

    const rows = await this.prisma.$queryRaw<ActivityRow[]>`
      WITH activity AS (
        SELECT substring(e.data->>'subject' from 10) AS "documentId",
               'read' AS kind, 'assistant' AS actor, e.at AS at
        FROM ai_run r
        JOIN ai_run_event e ON e."runId" = r.id
        WHERE r."workspaceId" = ${workspaceId}
          AND r."createdAt" >= ${runsFrom}
          AND e.kind = 'tool_call'
          AND e.at >= ${since} AND e.at <= ${now}
          AND e.data->>'status' = 'succeeded'
          AND e.data->>'subject' LIKE 'document:%'
          AND COALESCE(e.data->>'target', '') NOT LIKE 'document:%'
        UNION ALL
        SELECT j."documentId",
               CASE WHEN j.action = 'document.created' THEN 'created' ELSE 'write' END,
               CASE WHEN s."externalId" LIKE ${assistantSession} THEN 'assistant' ELSE 'agent' END,
               j."createdAt"
        FROM agent_write_journal j
        JOIN agent_session s ON s.id = j."sessionId"
        WHERE j."workspaceId" = ${workspaceId}
          AND j."createdAt" >= ${since} AND j."createdAt" <= ${now}
          AND j.action IN ('document.created', 'document.updated', 'document.moved', 'document.restored')
        UNION ALL
        SELECT sn."documentId", 'write', 'person', sn."createdAt"
        FROM document_snapshot sn
        JOIN document d ON d.id = sn."documentId"
        WHERE d."workspaceId" = ${workspaceId}
          AND sn.reason = 'SCHEDULED'
          AND sn."createdById" IS NOT NULL
          AND sn."createdAt" >= ${since} AND sn."createdAt" <= ${now}
        UNION ALL
        SELECT c."documentId", 'write', 'person', c."yjsUpdatedAt"
        FROM document_content c
        JOIN document d ON d.id = c."documentId"
        WHERE d."workspaceId" = ${workspaceId}
          AND c."yjsUpdatedById" IS NOT NULL
          AND c."yjsUpdatedAt" >= ${since} AND c."yjsUpdatedAt" <= ${now}
        UNION ALL
        SELECT a."targetId", 'write', 'person', a."createdAt"
        FROM audit_log a
        WHERE a."workspaceId" = ${workspaceId}
          AND a."targetType" = 'document'
          AND a.action IN ('document.renamed', 'document.moved', 'document.restored')
          AND a."actorId" IS NOT NULL
          AND a."createdAt" >= ${since} AND a."createdAt" <= ${now}
          AND NOT EXISTS (
            SELECT 1 FROM agent_write_journal j WHERE j."correlationId" = a."correlationId"
          )
        UNION ALL
        SELECT d.id, 'created', 'person', d."createdAt"
        FROM document d
        WHERE d."workspaceId" = ${workspaceId}
          AND d."createdById" IS NOT NULL
          AND d."createdAt" >= ${since} AND d."createdAt" <= ${now}
          AND NOT EXISTS (
            SELECT 1 FROM agent_write_journal j
            WHERE j."documentId" = d.id AND j.action = 'document.created'
          )
      )
      SELECT activity."documentId", activity.kind, activity.actor, activity.at
      FROM activity
      JOIN document page ON page.id = activity."documentId"
      WHERE page."workspaceId" = ${workspaceId}
        AND page."archivedAt" IS NULL
      ORDER BY activity.at DESC
      LIMIT ${limit}
    `;

    const truncated = rows.length > KNOWLEDGE_MAP_ACTIVITY_LIMIT;
    const events = rows
      .slice(0, KNOWLEDGE_MAP_ACTIVITY_LIMIT)
      .flatMap((row) => toActivityEvent(row) ?? [])
      .reverse();
    return {
      workspaceId,
      since: since.toISOString(),
      until: now.toISOString(),
      events,
      truncated,
    };
  }
}
