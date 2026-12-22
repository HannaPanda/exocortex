import { type JobProgressStep, type QUEUE_NAMES } from '@exocortex/contracts';
import { type RedisEventBus } from '@exocortex/queue';

/**
 * The queues whose jobs report live progress to the browser, and the event
 * they report with.
 *
 * Everything else is excluded by name, each for a reason of its own.
 * `attachment-text` and `document-cover` are out because
 * `jobProgressPayloadSchema.queue` (frozen in `packages/contracts`) only ever
 * accepted the four original queues; cover generation reports its own outcome
 * through `document.cover.generated` instead.
 */
export interface JobProgressEvent {
  queue: Exclude<
    (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES],
    | typeof QUEUE_NAMES.attachmentText
    | typeof QUEUE_NAMES.documentCover
    // Nor does a composition: it runs minutes after the edit that caused it,
    // and reports through `document.overview.updated` (issue #53).
    | typeof QUEUE_NAMES.documentOverview
    // The calendar sync has no workspace in its payload and no browser
    // waiting on it, so it reports nothing over the progress channel.
    | typeof QUEUE_NAMES.calendarSync
    // Nor does memory capture: by the time it runs, the session that
    // triggered it has ended and its editor is gone.
    | typeof QUEUE_NAMES.memoryCapture
    // Nor does consolidation, which runs in the middle of the night.
    | typeof QUEUE_NAMES.memoryConsolidate
    // Nor does an entity rescan: nobody is waiting on it, and the page it
    // would report about is not the page anybody has open.
    | typeof QUEUE_NAMES.entityRescan
    // Nor does an automation: its progress is its run log, because it runs
    // for a rule somebody set up weeks ago, usually with nobody watching.
    | typeof QUEUE_NAMES.automation
    // Nor does a render: a build reports through `render.job.updated`, which
    // carries the status the dialog is actually waiting for, and a percentage
    // would be a guess -- nothing inside a LaTeX run says how far along it is.
    | typeof QUEUE_NAMES.render
    // Nor does a project build, for the same reason (issue #43, ADR-027):
    // `project.build.updated` carries the status, and latexmk says nothing
    // about how far through its passes it is.
    | typeof QUEUE_NAMES.projectBuild
    // Nor does a push notification: the device it is aimed at is precisely
    // the one nobody is looking at (issue #30, ADR-048).
    | typeof QUEUE_NAMES.push
    // Nor does a mail, for the same reason one layer further out: it has no
    // workspace, and its reader is not in a browser here (issue #102).
    | typeof QUEUE_NAMES.mail
    // Nor does a workflow step: a run's progress is its history, read from
    // the run, and a step is over before a bar could move (issue #161).
    | typeof QUEUE_NAMES.workflow
    // Nor does a requested compaction: it is one summariser call, and it
    // reports through `ai.conversation.compacted` or
    // `ai.conversation.compaction_failed` (issue #287).
    | typeof QUEUE_NAMES.conversationCompaction
    // Nor does a title suggestion: the request that asked for it is still
    // open and receives the answer itself (issue #233).
    | typeof QUEUE_NAMES.conversationTitle
    // Nor do page symbols: the picker's request receives them itself (issue #351).
    | typeof QUEUE_NAMES.pageIconSuggestion
    // Nor does a search's short answer: the search area's request receives it (issue #298).
    | typeof QUEUE_NAMES.searchAnswer
    // Nor does a picture: the request that asked for it receives it (issue #350).
    | typeof QUEUE_NAMES.imageGeneration
    // Nor does a voice message: the request that sent it receives the text (issue #211).
    | typeof QUEUE_NAMES.transcription
    // Nor does an AI fill: its cells are its progress, and each one reports
    // as `database.ai_fill.changed` or as the row it wrote (issue #237).
    | typeof QUEUE_NAMES.databaseAiFill
    // Nor does a Notion import: its progress is on its row, which the
    // dialog reads while the import runs (issue #390).
    | typeof QUEUE_NAMES.notionImport
    // Nor does a search judged in shadow mode: nobody is waiting for it at
    // all, and its outcome is a record (issue #108).
    | typeof QUEUE_NAMES.decisionShadow
    // Nor does a personal data export: its status is on its row, which the
    // settings dialog reads while it runs, and it has no workspace (issue #150).
    | typeof QUEUE_NAMES.accountExport
    // Nor does an account deletion: its progress is on its row, and the
    // person it is about can no longer sign in to watch (issue #150).
    | typeof QUEUE_NAMES.accountDeletion
    // Nor does a channel message: the person it is about is in a messenger,
    // not in a browser here, and its outcome is on its row (issue #211).
    | typeof QUEUE_NAMES.channelInbound
    | typeof QUEUE_NAMES.channelDelivery
    // Nor does an approved call: its end is announced on the bus as `call_ended` (issue #441).
    | typeof QUEUE_NAMES.approvedCall
    // Nor does the embedding backfill: it spans every workspace (issue #156).
    | typeof QUEUE_NAMES.embeddingBackfill
  >;
  workspaceId: string;
  correlationId: string;
  jobId: string;
  progress: number;
  step: JobProgressStep;
  documentId: string | null;
}

/** Publishes a `job.progress` event so the UI can show live progress. */
export function createProgressPublisher(
  bus: RedisEventBus,
): (event: JobProgressEvent) => Promise<void> {
  return async (event) => {
    const { queue, workspaceId, correlationId, jobId, progress, step, documentId } = event;
    await bus.publish({
      type: 'job.progress',
      workspaceId,
      correlationId,
      emittedAt: new Date().toISOString(),
      payload: { jobId, queue, progress, step, documentId },
    });
  };
}
