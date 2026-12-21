import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  type AiRunInspection,
  attentionResolutionSchema,
  parseMutationRefusal,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { renderMutationRefusal } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { KIND_FROM_PRISMA, STATUS_FROM } from '../attention/attention-mapper';
import { STATUS_FROM_PRISMA as CHANGESET_STATUS_FROM_PRISMA } from '../changesets/changeset-mapper';
import { readerLocale, type ReaderLocaleHeaders, readerTimeZone } from '../common/reader-locale';
import { PRISMA } from '../platform/platform.module';

import { requireRunReader } from './run-access';
import {
  buildRunInspection,
  parseEvents,
  referencedIds,
  type RunRelations,
} from './run-inspection';
import { mapAiRunRow } from './run-mapper';

/**
 * The run inspector's reads (issue #145, ADR-073).
 *
 * Who may inspect a run is who may read it (`GET /api/ai/runs/:id`): a
 * member of its workspace. The inspection shows less than that read does --
 * no prompt, no answer, only sizes, names and outcomes -- and names a page
 * only by a title the same member could open anyway, because the titles are
 * looked up in the run's workspace and nowhere else.
 */
@Injectable()
export class RunInspectionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
  ) {}

  async inspect(
    runId: string,
    userId: string,
    headers: ReaderLocaleHeaders,
  ): Promise<AiRunInspection> {
    const row = await requireRunReader(
      this.access,
      await this.prisma.aiRun.findUnique({ where: { id: runId } }),
      userId,
    );

    const [eventRows, relations] = await Promise.all([
      this.prisma.aiRunEvent.findMany({
        where: { runId },
        orderBy: { sequence: 'asc' },
        select: { sequence: true, kind: true, at: true, durationMs: true, data: true },
      }),
      this.loadRelations(runId),
    ]);
    const ids = referencedIds(parseEvents(eventRows));
    const [documents, savedQueries, attachments, ownConnections] = await Promise.all([
      this.prisma.document.findMany({
        // The granted pages too (issue #208), titled only inside the run's workspace.
        where: {
          id: {
            in: [...ids.documentIds, ...row.autonomousPageIds, ...row.autonomousSubtreeIds],
          },
          workspaceId: row.workspaceId,
        },
        select: { id: true, title: true },
      }),
      this.prisma.savedQuery.findMany({
        where: { id: { in: ids.savedQueryIds }, workspaceId: row.workspaceId },
        select: { id: true, name: true },
      }),
      // The files the run read (issue #397), named only inside its workspace.
      this.prisma.attachment.findMany({
        where: { id: { in: ids.attachmentIds }, workspaceId: row.workspaceId },
        select: { id: true, filename: true },
      }),
      // The connections the reader may see named (issue #406): their own,
      // the run's workspace's and the deployment's. Another person's
      // connection is identified to nobody but that person.
      this.prisma.aiProviderConnection.findMany({
        where: {
          OR: [
            { scope: 'USER', ownerUserId: userId },
            { scope: 'WORKSPACE', workspaceId: row.workspaceId },
            { scope: 'SYSTEM' },
          ],
        },
        select: { id: true, label: true, provider: true, scope: true },
      }),
    ]);

    const locale = await readerLocale(this.prisma, userId, headers);
    const run = mapAiRunRow(row, locale);
    const refusalWords = serverTranslator(locale, 'diagnostics', readerTimeZone(headers));
    return buildRunInspection({
      // Why a write was refused (issue #428), in the reader's language.
      describeRefusal: (refusal) => {
        const detail = parseMutationRefusal(refusal);
        return detail === null ? null : renderMutationRefusal(refusalWords, detail);
      },
      // The answer is the run's, not the inspector's: it stays behind
      // `GET /api/ai/runs/:id`, and the inspection carries no text at all.
      run: { ...run, resultText: null },
      row,
      events: eventRows,
      relations,
      titles: {
        documents: new Map(documents.map((document) => [document.id, document.title])),
        savedQueries: new Map(savedQueries.map((query) => [query.id, query.name])),
        attachments: new Map(attachments.map((file) => [file.id, file.filename])),
        connections: new Map(
          ownConnections.map((entry) => [
            entry.id,
            { label: entry.label, provider: entry.provider, own: entry.scope === 'USER' },
          ]),
        ),
      },
    });
  }

  /** What other tables already know about the run; never copied into its timeline. */
  private async loadRelations(runId: string): Promise<RunRelations> {
    const [attention, changesets, checkpoints, resumedFrom] = await Promise.all([
      this.prisma.attentionItem.findMany({
        where: { aiRunId: runId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          kind: true,
          status: true,
          title: true,
          blocking: true,
          createdAt: true,
          settledAt: true,
          resolution: true,
        },
      }),
      this.prisma.changeset.findMany({
        where: { aiRunId: runId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, title: true, status: true, createdAt: true },
      }),
      this.prisma.workItemCheckpoint.findMany({
        where: { aiRunId: runId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, trigger: true, createdAt: true },
      }),
      // The answers that carried an earlier run on in this one (ADR-068).
      this.prisma.attentionItem.findMany({
        where: { resolution: { path: ['resumedRunId'], equals: runId } },
        select: { aiRunId: true, settledAt: true, createdAt: true },
      }),
    ]);

    return {
      attention: attention.map((item) => {
        const resolution = attentionResolutionSchema.safeParse(item.resolution);
        return {
          id: item.id,
          kind: KIND_FROM_PRISMA[item.kind],
          status: STATUS_FROM[item.status],
          title: item.title,
          blocking: item.blocking,
          createdAt: item.createdAt,
          settledAt: item.settledAt,
          resumedRunId: resolution.success ? (resolution.data.resumedRunId ?? null) : null,
        };
      }),
      changesets: changesets.map((changeset) => ({
        ...changeset,
        status: CHANGESET_STATUS_FROM_PRISMA[changeset.status],
      })),
      checkpoints: checkpoints.map((checkpoint) => ({
        ...checkpoint,
        trigger: checkpoint.trigger.toLowerCase(),
      })),
      resumedFrom: resumedFrom.flatMap((item) =>
        item.aiRunId === null || item.aiRunId === runId
          ? []
          : [{ runId: item.aiRunId, at: item.settledAt ?? item.createdAt }],
      ),
    };
  }
}
