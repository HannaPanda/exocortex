import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canEditDocument, WorkspaceAccessService } from '@exocortex/auth';
import { type SetWorkItemAutonomyRequest, type WorkItemResponse } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform.module';

import { type WorkItemActor } from './work-item-actor';
import { writeEvents } from './work-item-events';
import { WorkItemsService } from './work-items.service';

/**
 * Granting and withdrawing scoped autonomy (issue #208, ADR-118).
 *
 * The grant is what every scoped run of this item is held to, so it is a
 * person's decision at the browser, like publishing a workflow (ADR-080):
 * the session cookie says so, not the absence of an agent header. Every
 * token is refused, a person's own included. Each page must be in the item's
 * workspace and editable by the person granting it, so nobody can grant a
 * run more than they could do themselves.
 */
@Injectable()
export class WorkItemAutonomyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    private readonly workItems: WorkItemsService,
  ) {}

  async set(input: {
    workItemId: string;
    actor: WorkItemActor;
    viaBrowser: boolean;
    request: SetWorkItemAutonomyRequest;
    correlationId: string;
  }): Promise<WorkItemResponse> {
    const { actor } = input;
    if (!input.viaBrowser || actor.kind !== 'human') {
      throw new AppError(
        'work_item_autonomy_human_only',
        'Granting a work item pages to write by itself is decided by a person in the browser',
      );
    }
    const existing = await this.workItems.loadRow(input.workItemId);
    await this.workItems.assertMayUpdate(existing, actor.userId, false);
    const pageIds = [...new Set(input.request.pageIds)];
    await this.assertGrantable(existing.workspaceId, pageIds, actor.userId);

    await this.prisma.$transaction(async (tx) => {
      await tx.workItem.update({
        where: { id: existing.id },
        data: {
          autonomousPageIds: pageIds,
          autonomyGrantedById: pageIds.length === 0 ? null : actor.userId,
          autonomyGrantedAt: pageIds.length === 0 ? null : new Date(),
        },
      });
      // The history names the change and who made it; the pages themselves
      // are on the item, and the run keeps its own snapshot.
      await writeEvents(
        tx,
        existing.id,
        actor,
        [{ kind: 'UPDATED', data: { fields: ['autonomy'] } }],
        input.correlationId,
      );
    });
    await this.workItems.announce(
      existing.workspaceId,
      existing.id,
      'updated',
      input.correlationId,
    );
    return this.workItems.get({ workItemId: existing.id, userId: actor.userId });
  }

  private async assertGrantable(
    workspaceId: string,
    pageIds: readonly string[],
    userId: string,
  ): Promise<void> {
    for (const pageId of pageIds) {
      const context = await this.access.findDocumentContext(pageId, userId);
      if (context === null || context.workspaceId !== workspaceId) {
        throw new AppError(
          'work_item_autonomy_page_invalid',
          'Only pages of this work item’s workspace can be granted',
        );
      }
      if (context.document.type !== 'PAGE') {
        throw new AppError(
          'work_item_autonomy_page_invalid',
          'Only ordinary pages can be granted, not databases or projects',
        );
      }
      assertPolicy(canEditDocument(context.role, context.document));
    }
  }
}
