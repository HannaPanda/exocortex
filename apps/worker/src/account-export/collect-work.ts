/**
 * The further sections of a personal data export about delegated work and
 * the rules a person set up (issue #150, stage 4): work items, attention
 * items, proposals, automations, workflows, agent profiles, evals, render
 * templates and Notion imports. Read in batches like the rest
 * (`json-section.ts`); what each record keeps is decided in
 * `work-records.ts` and `personal-records.ts`.
 */
import {
  batchArgs,
  type FurtherSectionsInput,
  type JsonArrayWriter,
  writeAll,
} from './json-section';
import { notionImportRecord, renderTemplateRecord } from './personal-records';
import {
  agentProfileRecord,
  attentionItemRecord,
  automationRecord,
  changesetRecord,
  evalCaseRecord,
  evalReviewRecord,
  evalRunRecord,
  workflowRecord,
  workflowRunRecord,
  workItemRecord,
} from './work-records';

export async function workItems(
  { prisma, userId, access }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.workItem.findMany({
        where: { OR: [{ requesterId: userId }, { assigneeId: userId }] },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          title: true,
          goal: true,
          status: true,
          statusReason: true,
          priority: true,
          requesterKind: true,
          requesterId: true,
          assigneeKind: true,
          assigneeId: true,
          acceptanceCriteria: true,
          result: true,
          budgetMicroUsd: true,
          dueAt: true,
          writeMode: true,
          parentId: true,
          createdAt: true,
          updatedAt: true,
          closedAt: true,
          events: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { kind: true, actorId: true, note: true, createdAt: true },
          },
          checkpoints: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              trigger: true,
              authorId: true,
              system: true,
              summary: true,
              state: true,
              provider: true,
              model: true,
              createdAt: true,
            },
          },
          refs: { select: { documentId: true, role: true } },
        },
      }),
    (row) => workItemRecord(row, userId, access),
  );
}

export async function attentionItems(
  { prisma, userId, access }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.attentionItem.findMany({
        where: {
          OR: [{ raisedById: userId }, { recipientId: userId }, { settledById: userId }],
        },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          kind: true,
          status: true,
          title: true,
          reason: true,
          urgency: true,
          recipientId: true,
          raisedByKind: true,
          raisedById: true,
          system: true,
          workItemId: true,
          options: true,
          blocking: true,
          context: true,
          action: true,
          settledAt: true,
          settledByKind: true,
          settledById: true,
          resolution: true,
          createdAt: true,
        },
      }),
    (row) => attentionItemRecord(row, userId, access),
  );
}

export async function changesets(
  { prisma, userId, access }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.changeset.findMany({
        where: {
          OR: [{ proposedById: userId }, { changes: { some: { decidedById: userId } } }],
        },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          title: true,
          message: true,
          status: true,
          proposerKind: true,
          proposedById: true,
          workItemId: true,
          createdAt: true,
          submittedAt: true,
          closedAt: true,
          changes: {
            orderBy: { position: 'asc' },
            select: {
              id: true,
              position: true,
              kind: true,
              documentId: true,
              title: true,
              request: true,
              message: true,
              status: true,
              decidedAt: true,
              decidedById: true,
              decisionNote: true,
            },
          },
        },
      }),
    (row) => changesetRecord(row, userId, access),
  );
}

export async function automations({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.automationRule.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        // The signing secret's ciphertext is read only to say whether one
        // exists; its IV, tag and key version are not read at all.
        select: {
          id: true,
          workspaceId: true,
          name: true,
          enabled: true,
          scope: true,
          scopeDocumentId: true,
          triggers: true,
          debounceSeconds: true,
          scheduleKind: true,
          scheduleAt: true,
          scheduleTime: true,
          scheduleWeekday: true,
          scheduleDayOfMonth: true,
          scheduleCron: true,
          scheduleTimeZone: true,
          nextRunAt: true,
          action: true,
          webhookUrl: true,
          secretCiphertext: true,
          prompt: true,
          modelSlug: true,
          output: true,
          mailSubject: true,
          agentProfileId: true,
          startWorkItemRun: true,
          consecutiveFailures: true,
          disabledReason: true,
          disabledAt: true,
          lastTriggeredAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    automationRecord,
  );
}

export async function workflows(
  { prisma, userId, access }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.workflow.findMany({
        where: {
          OR: [
            { createdById: userId },
            { draftAuthorId: userId },
            { enabledById: userId },
            { versions: { some: { OR: [{ draftAuthorId: userId }, { publishedById: userId }] } } },
          ],
        },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          draftGraph: true,
          draftRevision: true,
          enabled: true,
          enabledById: true,
          createdById: true,
          draftAuthorKind: true,
          draftAuthorId: true,
          draftAuthoredAt: true,
          createdAt: true,
          updatedAt: true,
          versions: {
            orderBy: { version: 'asc' },
            select: {
              id: true,
              version: true,
              graph: true,
              publishedById: true,
              publishedAt: true,
              draftAuthorId: true,
            },
          },
        },
      }),
    (row) => workflowRecord(row, userId, access),
  );
}

export async function workflowRuns({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.workflowRun.findMany({
        where: { startedById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workflowId: true,
          workspaceId: true,
          status: true,
          origin: true,
          spentMicroUsd: true,
          errorCode: true,
          createdAt: true,
          startedAt: true,
          finishedAt: true,
        },
      }),
    workflowRunRecord,
  );
}

export async function agentProfiles(
  { prisma, userId }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.agentProfile.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          instructions: true,
          modelSlug: true,
          writeMode: true,
          approvalPolicy: true,
          toolDomains: true,
          budgetMicroUsdPerRun: true,
          budgetMicroUsdPerTask: true,
          isDefault: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    agentProfileRecord,
  );
}

export async function evalCases({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.evalCase.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          suite: true,
          prompt: true,
          replayMode: true,
          criteria: true,
          invariants: true,
          expectedOutcome: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    evalCaseRecord,
  );
}

export async function evalRuns({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.evalRun.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          label: true,
          suite: true,
          repetitions: true,
          createdAt: true,
        },
      }),
    evalRunRecord,
  );
}

export async function evalReviews({ prisma, userId }: FurtherSectionsInput, out: JsonArrayWriter) {
  await writeAll(
    out,
    (after) =>
      prisma.evalAttempt.findMany({
        where: { reviewedById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          evalRunId: true,
          workspaceId: true,
          caseId: true,
          reviewVerdict: true,
          reviewScore: true,
          reviewNote: true,
          reviewedAt: true,
        },
      }),
    evalReviewRecord,
  );
}

export async function renderTemplates(
  { prisma, userId }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.renderTemplate.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          renderer: true,
          source: true,
          variables: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    renderTemplateRecord,
  );
}

export async function notionImports(
  { prisma, userId }: FurtherSectionsInput,
  out: JsonArrayWriter,
) {
  await writeAll(
    out,
    (after) =>
      prisma.notionImport.findMany({
        where: { createdById: userId },
        ...batchArgs(after),
        select: {
          id: true,
          workspaceId: true,
          sourceFilename: true,
          sourceBytes: true,
          rootDocumentId: true,
          status: true,
          errorCode: true,
          plannedEntries: true,
          importedEntries: true,
          failedEntries: true,
          skippedEntries: true,
          createdAt: true,
          finishedAt: true,
        },
      }),
    notionImportRecord,
  );
}
