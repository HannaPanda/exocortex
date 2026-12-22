import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canCreateDocument,
  canEditDocument,
  canReadDocument,
  canReadWorkspace,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type AiRuleListResponse,
  type ArchiveDocumentResponse,
  type CreateDocumentRequest,
  type DeleteDocumentsResponse,
  type DocumentDeletionPreview,
  type DocumentDetail,
  type DocumentSummary,
  type IndexDocumentJob,
  type MoveDocumentRequest,
  QUEUE_NAMES,
  ruleCommandName,
  ruleCommands,
  type UpdateDocumentRequest,
  type UpdateDocumentResponse,
} from '@exocortex/contracts';
import { collectAncestors, type PrismaClient } from '@exocortex/database';
import { createEmptyYjsState, EXOCORTEX_SCHEMA_VERSION } from '@exocortex/editor';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';
import { RealtimeService } from '../realtime/realtime.service';

import { DocumentMoveService } from './document-move.service';
import { resolveOrderKey } from './document-order';
import {
  AI_RULE_MODE_TO_CONTRACT,
  AI_RULE_MODE_TO_DB,
  DOCUMENT_SELECT,
  type DocumentRow,
  LAYOUT_TO_DB,
  OVERVIEW_MODE_TO_DB,
  toIconColor,
  toSummary,
} from './document-shape';
import { DocumentTrashService } from './document-trash.service';
import { visiblePath } from './share-visibility';

/** The fields `exo_page_rename` sends; see `unchangedSummary`. */
const RENAME_FIELDS: ReadonlySet<string> = new Set(['title', 'icon', 'iconColor']);

/** Re-exported so the many callers that import them from here keep working. */
export { DOCUMENT_SELECT, toIconColor, toSummary } from './document-shape';

/**
 * Document domain service.
 *
 * All hierarchy rules live here, not in the controller:
 *  * arbitrary nesting with fractional `orderKey` ordering
 *  * cross-workspace parents are rejected
 *  * circular moves are rejected
 *  * archived documents are read-only
 *  * moves run in a single transaction
 *  * destructive operations write an audit entry
 */
@Injectable()
export class DocumentsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly access: WorkspaceAccessService,
    private readonly outbox: OutboxService,
    private readonly realtime: RealtimeService,
    private readonly trash: DocumentTrashService,
    private readonly moves: DocumentMoveService,
  ) {}

  // Delegated rather than moved outright: `DocumentsService` is what the
  // document controller already holds, and splitting the work is not a reason
  // to make it learn three more names.

  /**
   * Moves a document. Transactional, cycle-safe and audited.
   *
   * A `workspaceId` in the request that differs from the document's current
   * workspace carries the whole subtree into the other workspace instead of
   * re-parenting a single row.
   */
  async move(input: {
    documentId: string;
    userId: string;
    request: MoveDocumentRequest;
    correlationId: string;
  }): Promise<DocumentSummary> {
    return this.moves.move(input);
  }

  async archive(input: {
    documentId: string;
    userId: string;
    correlationId: string;
  }): Promise<ArchiveDocumentResponse> {
    return this.trash.archive(input);
  }

  async restore(input: {
    documentId: string;
    userId: string;
    correlationId: string;
  }): Promise<DocumentSummary> {
    return this.trash.restore(input);
  }

  async previewDeletion(input: {
    documentIds: string[];
    userId: string;
  }): Promise<DocumentDeletionPreview[]> {
    return this.trash.previewDeletion(input);
  }

  async deletePermanently(input: {
    documentIds: string[];
    userId: string;
    correlationId: string;
    /** When given, every document must belong to this workspace. */
    workspaceId?: string;
  }): Promise<DeleteDocumentsResponse> {
    return this.trash.deletePermanently(input);
  }

  async getDetail(documentId: string, userId: string): Promise<DocumentDetail> {
    const context = await this.access.requireDocumentContext(documentId, userId);
    assertPolicy(canReadDocument(context.role, context.document, context.workspaceId));

    const [row, content, siblings] = await Promise.all([
      this.prisma.document.findUniqueOrThrow({
        where: { id: documentId },
        select: {
          ...DOCUMENT_SELECT,
          aiRuleMode: true,
          aiRuleTrigger: true,
          aiRulePriority: true,
          descriptionHidden: true,
          createdBy: { select: { name: true } },
          updatedBy: { select: { name: true } },
        },
      }),
      this.prisma.documentContent.findUnique({
        where: { documentId },
        select: { materializedAt: true, schemaVersion: true },
      }),
      this.prisma.document.findMany({
        where: { workspaceId: context.workspaceId },
        select: {
          id: true,
          parentId: true,
          orderKey: true,
          title: true,
          icon: true,
          iconColor: true,
          type: true,
        },
      }),
    ]);

    // Cut at the root of the grant for a caller who is here through a share
    // (issue #83): the sections above a shared page were not shared.
    const ancestors = visiblePath(collectAncestors(siblings, documentId), context.grant);
    // The immediate parent's type, read from the workspace-wide list already
    // fetched above rather than a second query: it is what tells the context
    // panel apart a database row (`PAGE` under a `COLLECTION`, ADR-011) from an
    // ordinary sub-page.
    const parentType =
      row.parentId === null || !ancestors.some((entry) => entry.id === row.parentId)
        ? null
        : (siblings.find((entry) => entry.id === row.parentId)?.type ?? null);
    // Only a database itself has rows; the count is one extra query, run only
    // when the question actually applies.
    const rowCount =
      row.type === 'COLLECTION'
        ? await this.prisma.document.count({ where: { parentId: documentId, archivedAt: null } })
        : null;

    return {
      ...toSummary(row),
      access: row.archivedAt !== null || context.role === 'GUEST' ? 'read' : 'write',
      breadcrumb: ancestors.map((entry) => ({
        id: entry.id,
        title: entry.title,
        icon: entry.icon,
        iconColor: toIconColor(entry.iconColor),
      })),
      materializedAt: content?.materializedAt?.toISOString() ?? null,
      schemaVersion: content?.schemaVersion ?? EXOCORTEX_SCHEMA_VERSION,
      aiRuleMode: AI_RULE_MODE_TO_CONTRACT[row.aiRuleMode],
      aiRuleTrigger: row.aiRuleTrigger,
      aiRulePriority: row.aiRulePriority,
      createdByName: row.createdBy.name,
      updatedByName: row.updatedBy.name,
      parentType,
      rowCount,
      descriptionHidden: row.descriptionHidden,
      // A share cannot be passed on (issue #83, ADR-044), and handing a page
      // outward is the ADMIN bar rather than the writing one.
      canShare:
        context.grant.source === 'membership' &&
        (context.role === 'ADMIN' || context.role === 'OWNER'),
      viaShare: context.grant.source === 'share',
    };
  }

  async create(input: {
    workspaceId: string;
    userId: string;
    request: CreateDocumentRequest;
    correlationId: string;
    /**
     * Marks the new page as the workspace's inbox (issue #71, ADR-036). A
     * service option rather than a field on the request: the flag is not
     * something a caller of `POST /documents` gets to set, and the inbox is
     * created by exactly one code path, `InboxService`. A second inbox is
     * refused by the partial unique index, which surfaces here as a failed
     * transaction rather than a silent duplicate.
     */
    isInbox?: boolean;
    /** What the new page is for (issue #451); the inbox starts out with one. */
    description?: string;
    /**
     * The Yjs state the new page starts out with, instead of an empty one
     * (issue #79, ADR-039). Only a page that does not exist yet can be given
     * one: a *new* document has no history to merge with and nobody has it
     * open, which is exactly what makes handing it finished binary state safe
     * here and unsafe everywhere else (ADR-004/005, and the duplication a
     * rebuilt state caused on an existing page). A write to a page that
     * already exists goes through `DocumentContentService.write`, which edits
     * the state and tells the open session.
     */
    initialYjsState?: Uint8Array;
  }): Promise<DocumentSummary> {
    const parentId = input.request.parentId ?? null;
    // Anchored at the parent (issue #83, ADR-044): the authority to create
    // comes from the workspace, but whether *this credential* may create here
    // is decided by where "here" is. A confined token creating at the root is
    // refused, which is the case that would otherwise walk straight out of the
    // branch it was confined to.
    const role = await this.access.requireRoleAnchoredAt(input.workspaceId, input.userId, parentId);
    assertPolicy(canCreateDocument(role));

    if (parentId !== null) {
      const parent = await this.loadDocumentOrThrow(parentId);
      if (parent.workspaceId !== input.workspaceId) {
        throw new AppError(
          'document_cross_workspace',
          'The parent document belongs to a different workspace',
        );
      }
      if (parent.archivedAt !== null) {
        throw new AppError('document_archived', 'Cannot create a page under an archived parent');
      }
    }

    const orderKey = await resolveOrderKey(this.prisma, {
      workspaceId: input.workspaceId,
      parentId,
      afterSiblingId: input.request.afterSiblingId ?? null,
      beforeSiblingId: input.request.beforeSiblingId ?? null,
    });

    const created = await this.prisma.$transaction(async (tx) => {
      const document = await tx.document.create({
        data: {
          workspaceId: input.workspaceId,
          parentId,
          type: input.request.type,
          title: input.request.title,
          description: input.description ?? null,
          icon: input.request.icon ?? null,
          iconColor: input.request.iconColor ?? null,
          // A database is unusable in the reading measure, so it defaults to
          // the full width while a page defaults to the measure.
          layout:
            input.request.layout !== undefined
              ? LAYOUT_TO_DB[input.request.layout]
              : input.request.type === 'COLLECTION'
                ? 'FULL'
                : 'NARROW',
          orderKey,
          isInbox: input.isInbox ?? false,
          createdById: input.userId,
          updatedById: input.userId,
        },
        select: DOCUMENT_SELECT,
      });

      // Every document owns a content row from the start, so the collaboration
      // server always finds canonical Yjs state to load.
      await tx.documentContent.create({
        data: {
          documentId: document.id,
          yjsState: Buffer.from(input.initialYjsState ?? createEmptyYjsState()),
          schemaVersion: EXOCORTEX_SCHEMA_VERSION,
        },
      });

      await this.outbox.writeEvent(tx, {
        workspaceId: input.workspaceId,
        type: 'document.created',
        payload: { documentId: document.id },
        correlationId: input.correlationId,
      });

      return document;
    });

    const summary = toSummary(created);
    await this.realtime.emit('document.created', input.workspaceId, input.correlationId, {
      document: summary,
    });
    await this.enqueueIndexing(created.id, input.workspaceId, 'title_changed', input.correlationId);

    // A page that starts out with content has derived fields that do not exist
    // yet: the Markdown, the plain text, the reference index and the comment
    // anchors all come out of materialization, and nothing else enqueues it
    // for a page nobody has opened.
    if (input.initialYjsState !== undefined) {
      await this.queues.enqueue(QUEUE_NAMES.documentMaterialization, {
        correlationId: input.correlationId,
        documentId: created.id,
        workspaceId: input.workspaceId,
        yjsUpdatedAt: Date.now(),
        reason: 'manual',
      });
    }

    this.logger.info('Document created', {
      documentId: created.id,
      workspaceId: input.workspaceId,
      correlationId: input.correlationId,
    });
    return summary;
  }

  async update(input: {
    documentId: string;
    userId: string;
    request: UpdateDocumentRequest;
    correlationId: string;
  }): Promise<UpdateDocumentResponse> {
    const context = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(context.role, context.document));
    const unchanged = await this.unchangedSummary(input.documentId, input.request);
    if (unchanged !== null) return unchanged;

    if (input.request.aiRuleMode === 'on_demand') {
      const stored = await this.prisma.document.findUnique({
        where: { id: input.documentId },
        select: { title: true, aiRuleTrigger: true },
      });
      const trigger =
        (input.request.aiRuleTrigger === undefined
          ? stored?.aiRuleTrigger
          : input.request.aiRuleTrigger) ?? '';
      const title = input.request.title ?? stored?.title ?? '';
      // Without a trigger the rule is called by its command only (issue #461);
      // with neither, nothing could ever load it.
      if (trigger.trim() === '' && ruleCommandName(title) === '') {
        throw AppError.validation(
          'An ON_DEMAND rule page needs an aiRuleTrigger, or a title that makes a chat command',
        );
      }
    }

    if (input.request.coverAttachmentId !== undefined && input.request.coverAttachmentId !== null) {
      await this.assertUsableCover(
        input.request.coverAttachmentId,
        context.workspaceId,
        input.userId,
      );
    }

    const renamed =
      input.request.title !== undefined && input.request.title !== context.document.title;

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.document.update({
        where: { id: input.documentId },
        data: this.updateData(input.request, input.userId),
        select: DOCUMENT_SELECT,
      });

      // A rename moves a title from one page to another, and every reference
      // written as `[[Titel]]` addresses the title, not the page (issue #19).
      // The reference index therefore has to be re-resolved, and it has to
      // happen reliably, so it goes through the outbox rather than a
      // fire-and-forget call (ADR-010). Written only on an actual rename: an
      // event per icon change would be a storm for nothing.
      if (renamed) {
        await this.outbox.writeEvent(tx, {
          workspaceId: context.workspaceId,
          type: 'document.updated',
          payload: { documentId: input.documentId },
          correlationId: input.correlationId,
          // So an AI run's rename can be taken back while the title is
          // still the one it gave (issue #248).
          structure: {
            kind: 'renamed',
            from: context.document.title,
            to: input.request.title ?? context.document.title,
          },
        });
        // The title itself has no other history (`Document` only stores the
        // current one), so a rename needs its own audit entry to be
        // reconstructable later (issue #20, the Aktivität tab). Titles are
        // structural metadata, not document content, so this stays within
        // what `AuditLog`'s doc comment allows.
        await this.outbox.writeAudit(tx, {
          workspaceId: context.workspaceId,
          actorId: input.userId,
          action: 'document.renamed',
          targetType: 'document',
          targetId: input.documentId,
          correlationId: input.correlationId,
          metadata: {
            previousTitle: context.document.title,
            nextTitle: input.request.title ?? context.document.title,
          },
        });
      }

      return row;
    });

    const summary = toSummary(updated);
    await this.realtime.emit('document.updated', context.workspaceId, input.correlationId, {
      document: summary,
    });
    if (input.request.title !== undefined || input.request.description !== undefined) {
      await this.enqueueIndexing(
        input.documentId,
        context.workspaceId,
        input.request.title === undefined ? 'description_changed' : 'title_changed',
        input.correlationId,
      );
    }
    // Marking a page as an overview is what starts composing it (ADR-028).
    // Without this the page would stay blank until somebody happened to edit
    // one of its children, which is the wrong moment to find out whether the
    // feature works. A repeated request costs one job that finds its input
    // hash unchanged and returns.
    if (input.request.overviewMode === 'auto') {
      await this.queues.enqueue(QUEUE_NAMES.documentOverview, {
        correlationId: input.correlationId,
        documentId: input.documentId,
        workspaceId: context.workspaceId,
        reason: 'marked',
        force: false,
        depth: 0,
      });
    }
    return summary;
  }

  /**
   * The page as it is, when the request would set nothing it does not already
   * have (issue #217): a rename to its own title, an icon it already wears.
   * Answered without writing, so `updatedAt` stays, no `document.updated`
   * reaches open sessions, the search index is not asked again and the
   * activity feed and the agent journal stay empty. The built-in AI once
   * renamed a page fifteen times to the title it had, each one a write.
   *
   * Only the fields a rename carries are compared. Anything else in the
   * request takes the ordinary path, because its mapping is not one-to-one
   * (a cover preset clears the picture, a description of `''` is `null`).
   */
  private async unchangedSummary(
    documentId: string,
    request: UpdateDocumentRequest,
  ): Promise<UpdateDocumentResponse | null> {
    const named = Object.entries(request).filter(([, value]) => value !== undefined);
    if (!named.every(([key]) => RENAME_FIELDS.has(key))) return null;
    const row = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: DOCUMENT_SELECT,
    });
    if (row === null) return null;
    const current = toSummary(row);
    const same =
      (request.title === undefined || request.title === current.title) &&
      (request.icon === undefined || request.icon === current.icon) &&
      (request.iconColor === undefined || request.iconColor === current.iconColor);
    return same ? { ...current, unchanged: true } : null;
  }

  /** Field mapping of `PATCH /documents/:id`. Split out so `update` stays readable. */
  private updateData(request: UpdateDocumentRequest, userId: string) {
    return {
      ...(request.title === undefined ? {} : { title: request.title }),
      ...(request.icon === undefined ? {} : { icon: request.icon }),
      ...(request.iconColor === undefined ? {} : { iconColor: request.iconColor }),
      ...(request.layout === undefined ? {} : { layout: LAYOUT_TO_DB[request.layout] }),
      ...(request.coverAttachmentId === undefined
        ? {}
        : { coverAttachmentId: request.coverAttachmentId }),
      ...(request.coverPosition === undefined ? {} : { coverPosition: request.coverPosition }),
      // A page wears a picture or a gallery cover, never both (issue #335):
      // choosing one takes the other away, and removing a picture removes
      // whatever cover the page had.
      ...(request.coverPreset === undefined ? {} : { coverPreset: request.coverPreset }),
      ...(request.coverPreset !== undefined && request.coverPreset !== null
        ? { coverAttachmentId: null }
        : {}),
      ...(request.coverAttachmentId !== undefined && request.coverPreset === undefined
        ? { coverPreset: null }
        : {}),
      ...(request.aiRuleMode === undefined
        ? {}
        : { aiRuleMode: AI_RULE_MODE_TO_DB[request.aiRuleMode] }),
      ...(request.aiRuleTrigger === undefined
        ? {}
        : { aiRuleTrigger: request.aiRuleTrigger || null }),
      ...(request.aiRulePriority === undefined ? {} : { aiRulePriority: request.aiRulePriority }),
      ...(request.overviewMode === undefined
        ? {}
        : { overviewMode: OVERVIEW_MODE_TO_DB[request.overviewMode] }),
      ...(request.description === undefined
        ? {}
        : { description: request.description === '' ? null : request.description }),
      ...(request.descriptionHidden === undefined
        ? {}
        : { descriptionHidden: request.descriptionHidden }),
      updatedById: userId,
    };
  }

  /**
   * A cover has to be an image the workspace actually owns. Without this check
   * the reference alone would leak the existence of another workspace's
   * attachment, and a PDF set as a cover would render as a broken image.
   */
  private async assertUsableCover(
    attachmentId: string,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    // Only a file the caller may read themselves (issue #264): the access a
    // file has is the access of the page it hangs on, so somebody who reached
    // this page through a grant, or a confined credential, cannot name a file
    // of a page they were never given and hang it on theirs. Answered like a
    // file that does not exist.
    const reachable = await this.access.findAttachmentContext(attachmentId, userId);
    const attachment = reachable?.attachment ?? null;
    // A file on a chat message belongs to its conversation and goes with it
    // (issue #223), so it cannot become a page's cover.
    if (
      attachment === null ||
      attachment.deletedAt !== null ||
      attachment.workspaceId !== workspaceId ||
      attachment.conversationId !== null
    ) {
      throw AppError.notFound('Attachment');
    }
    if (!attachment.mimeType.startsWith('image/')) {
      throw AppError.validation('The cover attachment must be an image');
    }
  }

  async loadDocumentOrThrow(documentId: string): Promise<DocumentRow> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: DOCUMENT_SELECT,
    });
    if (document === null) throw AppError.notFound('Document');
    return document;
  }

  /**
   * Derives the fractional order key for a new position.
   *
   * Clients pass sibling anchors, never a key: the server owns ordering.
   */

  async enqueueIndexing(
    documentId: string,
    workspaceId: string,
    reason: IndexDocumentJob['reason'],
    correlationId: string,
  ): Promise<void> {
    await this.queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId,
      documentId,
      workspaceId,
      reason,
    });
  }

  /**
   * Active AI rule pages of a workspace (D5), ordered so the system prompt
   * concatenation is deterministic across runs.
   */
  async listAiRules(workspaceId: string, userId: string): Promise<AiRuleListResponse> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));

    const rows = await this.prisma.document.findMany({
      where: { workspaceId, archivedAt: null, aiRuleMode: { not: 'OFF' } },
      select: {
        id: true,
        title: true,
        aiRuleMode: true,
        aiRuleTrigger: true,
        aiRulePriority: true,
      },
      // The id last, so a rule's command (issue #458) is the same for every reader.
      orderBy: [{ aiRulePriority: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    });

    const commands = new Map(
      ruleCommands(
        rows
          .filter((row) => row.aiRuleMode === 'ON_DEMAND')
          .map((row) => ({ documentId: row.id, title: row.title })),
      ).map((command) => [command.documentId, command.name]),
    );
    return {
      rules: rows.map((row) => ({
        documentId: row.id,
        title: row.title,
        mode: AI_RULE_MODE_TO_CONTRACT[row.aiRuleMode],
        trigger: row.aiRuleTrigger,
        priority: row.aiRulePriority,
        command: commands.get(row.id) ?? null,
      })),
    };
  }
}
