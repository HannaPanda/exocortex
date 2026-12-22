import { Inject, Injectable } from '@nestjs/common';

import { type ApplicationEvent, type ApplicationEventType } from '@exocortex/contracts';
import { Prisma, type PrismaClient, type PrismaTransactionClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { PRISMA } from '../platform/platform-tokens';

import { type AgentWriteStructure, journalContent } from './agent-journal-blocks';
import {
  currentAgentSession,
  currentAutomation,
  currentWorkflowOrigin,
  getRequestContext,
} from './correlation';
import { LOGGER } from './logger.provider';

/** Actions recorded in the audit log. English identifiers, snake_case. */
export const AUDIT_ACTIONS = [
  'document.archived',
  'document.restored',
  /**
   * Deleted for good. The page it names no longer exists, which is exactly why
   * this entry has to: the audit log is the only place the deletion survives.
   */
  'document.deleted',
  'document.moved',
  'document.moved_workspace',
  'document.renamed',
  'document.snapshot_restored',
  /**
   * A grant on a page was handed out or withdrawn (issue #83, ADR-044).
   *
   * Permission-relevant by definition, which is what `AuditLog` is for. The
   * entry carries the kind of grant and the account it went to, never the raw
   * link token -- an audit log that held those would be a list of working
   * links, and a log is the one place a secret must never end up.
   */
  'document.shared',
  'document.share_revoked',
  'attachment.deleted',
  /** Out of the trash again, or gone for good (issue #413). */
  'attachment.restored',
  'attachment.purged',
  'workspace.renamed',
  'workspace.member_role_changed',
  'workspace.member_removed',
  'workspace.member_invited',
  'workspace.member_joined',
  'workspace.deleted',
  'database.property.deleted',
  'setting.updated',
  'workspace.setting.updated',
  'workspace.memory_flag_changed',
  /**
   * A workspace's own provider key was stored, replaced or removed (ADR-023).
   * The entry carries the purpose and the hint, never the value.
   */
  'workspace.credential.set',
  'workspace.credential.removed',
  /**
   * An agent profile was created, changed or deleted (issue #143, ADR-071).
   * It decides what every run under it may use, write and spend, so changing
   * one is permission-relevant. The entry names the fields and the revision,
   * never the instructions themselves.
   */
  'agent_profile.created',
  'agent_profile.updated',
  'agent_profile.deleted',
  /**
   * An agent workflow was created, changed, published, switched on or off, or
   * deleted (issue #160, ADR-075). An enabled workflow starts agents by
   * itself, so each of these is permission-relevant. The entry names fields,
   * versions and the graph's hash, never the graph.
   */
  'workflow.created',
  'workflow.updated',
  'workflow.published',
  'workflow.run.started',
  'workflow.run.cancelled',
  'workflow.enabled',
  'workflow.disabled',
  'workflow.deleted',
  /**
   * An external MCP server was connected, changed or removed, or one of its
   * tools was approved or blocked (issue #196, ADR-086). Each decides where
   * the workspace's data may go or what an agent may call there. The entry
   * names the key, the host, the fields and the tool's fingerprint, never the
   * secret or the address's path and query.
   */
  'external_mcp.server.created',
  'external_mcp.server.updated',
  'external_mcp.server.deleted',
  'external_mcp.tool.access',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface WriteAuditInput {
  workspaceId: string;
  actorId: string | null;
  action: AuditAction;
  targetType:
    | 'document'
    | 'attachment'
    | 'workspace'
    | 'workspace_member'
    | 'document_snapshot'
    | 'database_property'
    | 'setting'
    | 'workspace_credential'
    | 'invitation'
    | 'agent_profile'
    | 'workflow'
    | 'external_mcp_server';
  targetId: string;
  correlationId: string;
  /**
   * Small, non-sensitive metadata only. Document contents and secrets must never
   * be written here (docs/security.md).
   */
  metadata?: Record<string, string | number | boolean | null>;
}

export interface WriteOutboxInput {
  workspaceId: string;
  type: ApplicationEventType;
  payload: Record<string, unknown>;
  correlationId: string;
  /**
   * The snapshot holding the state *before* this write, for the agent write
   * journal (ADR-022). Passed by the three services that take one; a mutation
   * that snapshots nothing leaves it unset and is recorded as not revertable,
   * which is the honest answer rather than a guess at an older snapshot.
   */
  snapshotBeforeId?: string;
  /**
   * What a rename or a move changed, for the journal (issue #248). Passed by
   * the two services that make one, so an AI run's rename or move can be
   * taken back while the page is still where the run left it.
   */
  structure?: AgentWriteStructure;
}

/**
 * Events that name a page a bulk revert could act on.
 *
 * Not every event: a materialization or a job progress report is something the
 * system did to a page, not something an agent did to it, and a journal full
 * of those would bury the writes it exists to show.
 */
const JOURNALLED_EVENT_TYPES = new Set<ApplicationEventType>([
  'document.created',
  'document.updated',
  'document.content.replaced',
  'document.moved',
  'document.archived',
  'document.restored',
  'document.deleted',
]);

/** The journalled events that may change a page's content (issue #248). */
const CONTENT_EVENT_TYPES = new Set<ApplicationEventType>([
  'document.created',
  'document.updated',
  'document.content.replaced',
  'document.restored',
]);

/**
 * Transactional outbox and audit log.
 *
 * Both writes always happen inside the same transaction as the state change they
 * describe, so an event can never be lost and an audit entry can never exist for
 * a rolled-back operation. This is deliberately *not* a generic event-sourcing
 * framework (ADR-010).
 */
@Injectable()
export class OutboxService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Writes an outbox row inside an existing transaction. */
  async writeEvent(tx: PrismaTransactionClient, input: WriteOutboxInput): Promise<void> {
    // The automation origin is stamped onto the row rather than looked up
    // later, because "later" is the outbox dispatcher, running minutes after
    // the request has gone. Without it the dispatcher cannot tell a page a
    // person wrote from a page an automation wrote, and a rule whose action
    // writes would trigger itself for ever (issue #50, ADR-024).
    const automation = currentAutomation();
    // A workflow node's write is stamped the same way (issue #161). The depth
    // column counts automations and workflows together, so a chain through
    // both stops where a chain through either would.
    const workflow = currentWorkflowOrigin();
    await tx.outboxEvent.create({
      data: {
        workspaceId: input.workspaceId,
        type: input.type,
        payload: input.payload as Prisma.InputJsonObject,
        correlationId: input.correlationId,
        automationRuleId: automation?.ruleId ?? null,
        automationDepth: Math.max(automation?.depth ?? 0, workflow?.depth ?? 0),
        workflowId: workflow?.workflowId ?? null,
        workflowRunId: workflow?.runId ?? null,
        workflowNodeExecutionId: workflow?.executionId ?? null,
      },
    });
    await this.writeAgentJournal(tx, input);
  }

  /**
   * Records the write against the agent session that made it (ADR-022).
   *
   * Hung off the outbox rather than given a call of its own at every mutation
   * site: the events already pass through here in full, inside the very
   * transaction that changed the data, so the journal costs no second write
   * path and can never disagree with what actually happened.
   *
   * Silent in three cases, all of them "there is nothing to group": no agent
   * session named the connection, no user is attached to the request, or the
   * event is not about one page.
   */
  private async writeAgentJournal(
    tx: PrismaTransactionClient,
    input: WriteOutboxInput,
  ): Promise<void> {
    const agent = currentAgentSession();
    const actorId = getRequestContext()?.userId;
    if (agent === undefined || actorId === undefined) return;
    if (!JOURNALLED_EVENT_TYPES.has(input.type)) return;
    const documentId = input.payload.documentId;
    if (typeof documentId !== 'string') return;

    // The title is copied, not referenced: a page deleted for good still has
    // to have a name in the list of what was done to it.
    const document = await tx.document.findUnique({
      where: { id: documentId },
      select: { title: true },
    });

    const session = await tx.agentSession.upsert({
      where: { userId_externalId: { userId: actorId, externalId: agent.externalId } },
      // Created here as well as at `initialize`, because a connection that
      // never announced itself -- the built-in AI's tool loop has no handshake
      // -- still writes, and an unannounced write is exactly the one somebody
      // will want back.
      create: {
        externalId: agent.externalId,
        userId: actorId,
        clientLabel: agent.clientLabel ?? null,
      },
      update: { lastSeenAt: new Date() },
      select: { id: true },
    });

    // Which blocks the write changed, so one run can later be taken back
    // block by block without overwriting what somebody wrote since (#248),
    // and the page as the write left it, so a page the run created can tell
    // whether anybody wrote in it since. Not for a rename or a move, which
    // leave the content alone.
    const { blocks, pageAfter } = CONTENT_EVENT_TYPES.has(input.type)
      ? await journalContent(tx, documentId, input.snapshotBeforeId)
      : { blocks: null, pageAfter: null };

    await tx.agentWriteJournal.create({
      data: {
        sessionId: session.id,
        workspaceId: input.workspaceId,
        documentId,
        documentTitle: document?.title ?? null,
        actorId,
        action: input.type,
        snapshotBeforeId: input.snapshotBeforeId ?? null,
        writtenBlocks:
          blocks === null ? Prisma.DbNull : (blocks as unknown as Prisma.InputJsonArray),
        structure:
          input.structure === undefined
            ? Prisma.DbNull
            : (input.structure as unknown as Prisma.InputJsonObject),
        pageAfter,
        correlationId: input.correlationId,
      },
    });
  }

  /** Writes an audit entry inside an existing transaction. */
  async writeAudit(tx: PrismaTransactionClient, input: WriteAuditInput): Promise<void> {
    await tx.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        correlationId: input.correlationId,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonObject,
      },
    });
  }

  /** Reads recent audit entries. Used by tests and future admin views. */
  async listAudit(workspaceId: string, limit = 50) {
    return this.prisma.auditLog.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /** Number of outbox rows still waiting for dispatch. Used by health checks. */
  async pendingOutboxCount(): Promise<number> {
    return this.prisma.outboxEvent.count({ where: { processedAt: null } });
  }

  logDispatched(event: ApplicationEvent): void {
    this.logger.debug('Domain event dispatched', {
      type: event.type,
      workspaceId: event.workspaceId,
      correlationId: event.correlationId,
    });
  }
}
