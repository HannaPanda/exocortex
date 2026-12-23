import { z } from 'zod';

import { aiRunPhaseSchema, aiRunStatusSchema, aiUsageSchema } from './ai';
import { aiConversationCompactionErrorSchema } from './ai-conversations';
import { aiRunDiagnosisArgsSchema, aiRunKeyUnreadableArgsSchema } from './ai-diagnosis';
import { automationFailureReasonSchema } from './automations';
import { commentSchema } from './comments';
import { documentSummarySchema } from './documents';
import { overviewErrorDetailSchema } from './overviews';
import { idSchema, isoDateTimeSchema } from './primitives';
import { projectBuildStatusSchema } from './projects';
import { renderJobStatusSchema } from './render';
import { workspaceSchema } from './workspaces';

/**
 * Application realtime events.
 *
 * These travel over the dedicated Socket.IO channel served by the NestJS API
 * (`/realtime`). They are intentionally kept out of the Yjs/Hocuspocus protocol
 * (ADR-008).
 */
export const APPLICATION_EVENT_TYPES = [
  'workspace.updated',
  'document.created',
  'document.updated',
  'document.moved',
  'document.archived',
  'document.restored',
  'document.deleted',
  'document.materialized',
  'job.progress',
  'job.completed',
  'job.failed',
  'ai.run.progress',
  'ai.run.completed',
  'ai.run.failed',
  'database.property.changed',
  'database.view.changed',
  'database.row.updated',
  'database.ai_fill.changed',
  'ai.conversation.compacted',
  'ai.conversation.compaction_failed',
  'ai.run.tool_call',
  'ai.run.phase',
  'ai.run.reasoning',
  'document.content.replaced',
  'document.cover.generated',
  'document.overview.updated',
  'comment.created',
  'comment.updated',
  'comment.resolved',
  'comment.deleted',
  'render.job.updated',
  'project.files.changed',
  'project.build.updated',
  'saved-query.changed',
  'document.share.changed',
  'automation.disabled',
  'automation.run.failed',
  'work-item.changed',
  'attention.changed',
  'changeset.changed',
  'eval.changed',
  'agent.page.read',
] as const;

export const applicationEventTypeSchema = z.enum(APPLICATION_EVENT_TYPES);
export type ApplicationEventType = z.infer<typeof applicationEventTypeSchema>;

const envelope = <TType extends ApplicationEventType, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) =>
  z.object({
    type: z.literal(type),
    workspaceId: idSchema,
    emittedAt: isoDateTimeSchema,
    correlationId: z.string(),
    payload,
  });

/**
 * The steps a job reports to the browser, as codes the browser words in its
 * reader's language (`shell.jobProgress.steps`, ADR-062). Only the
 * materialization reports progress over the socket today, so these are its
 * steps; a queue that starts forwarding progress adds its own here.
 */
export const JOB_PROGRESS_STEPS = [
  'loading',
  'upToDate',
  'readingProject',
  'projectDone',
  'readingContent',
  'storing',
  'collectingLinks',
  'done',
  'failed',
] as const;
export type JobProgressStep = (typeof JOB_PROGRESS_STEPS)[number];

export const jobProgressPayloadSchema = z.object({
  jobId: z.string(),
  queue: z.enum(['document-materialization', 'search-indexing', 'ai', 'maintenance']),
  /** 0..100 */
  progress: z.number().min(0).max(100),
  /** The step reached, a code; never a sentence. */
  step: z.enum(JOB_PROGRESS_STEPS),
  documentId: idSchema.nullable().optional(),
});
export type JobProgressPayload = z.infer<typeof jobProgressPayloadSchema>;

export const jobResultPayloadSchema = jobProgressPayloadSchema.extend({
  durationMs: z.number().int().nonnegative(),
});

export const jobFailurePayloadSchema = jobProgressPayloadSchema.extend({
  /** Developer-facing English reason. The UI shows a generic message of its own. */
  reason: z.string(),
  attemptsMade: z.number().int().nonnegative(),
  willRetry: z.boolean(),
});

export const documentMaterializedPayloadSchema = z.object({
  documentId: idSchema,
  schemaVersion: z.number().int().nonnegative(),
  materializedAt: isoDateTimeSchema,
  plainTextLength: z.number().int().nonnegative(),
});

export const documentMovedPayloadSchema = z.object({
  document: documentSummarySchema,
  previousParentId: idSchema.nullable(),
});

/**
 * Minimal payload for all three database events: just the collection
 * document id, never row content. Clients invalidate their React Query keys
 * for that collection and refetch, matching how `document.moved` stays
 * intentionally thin.
 */
export const databaseChangedPayloadSchema = z.object({
  documentId: idSchema,
});

/**
 * A row's property values changed (issue #50).
 *
 * Carries the row as well as the collection, because the two answer different
 * questions: a client invalidates its query for the collection, and an
 * automation scoped to that database has to know *which* row changed in order
 * to act on it.
 */
export const databaseRowUpdatedPayloadSchema = databaseChangedPayloadSchema.extend({
  rowId: idSchema,
});

/**
 * An AI fill of a database column started, moved on or ended (issue #237).
 * A cell it wrote also arrives as `database.row.updated`; this one is for what
 * a value write does not say: a cell that failed, and the batch's own state.
 */
export const databaseAiFillChangedPayloadSchema = databaseChangedPayloadSchema.extend({
  runId: idSchema,
  status: aiRunStatusSchema,
});

export const aiRunProgressPayloadSchema = z.object({
  runId: idSchema,
  status: aiRunStatusSchema,
  /** Incremental text delta produced by the provider. */
  delta: z.string().default(''),
  /** Monotonic sequence number so clients can detect gaps. */
  sequence: z.number().int().nonnegative(),
  /**
   * The person a requester-only run belongs to (issue #357,
   * `aiRunIsRequesterOnly`), or `null` for a run the workspace shares. Set,
   * the gateway hands this event whole to that person's sockets alone and the
   * rest of the room a copy without its text, which is all the "AI works
   * here" hint needs (ADR-094).
   */
  recipientUserId: idSchema.nullable().default(null),
});

export const aiRunCompletedPayloadSchema = z.object({
  runId: idSchema,
  status: aiRunStatusSchema,
  text: z.string(),
  usage: aiUsageSchema.nullable(),
  /** As on `ai.run.progress` (issue #357). */
  recipientUserId: idSchema.nullable().default(null),
});

export const aiRunFailedPayloadSchema = z.object({
  runId: idSchema,
  status: aiRunStatusSchema,
  errorCode: z.string(),
  reason: z.string(),
  /**
   * The German diagnosis, so the panel can show it without waiting for the
   * next poll of the run (issue #118). Same text as `AiRun.errorDetail`;
   * `null` wherever the code alone is the whole story.
   */
  detail: z.string().nullable(),
  /**
   * The diagnosis as key and arguments (`aiRunDiagnosisSchema`), which the
   * panel renders in the viewer's language; `detail` is the fallback for a
   * key it does not know (issue #98, ADR-062).
   */
  detailKey: z.string().nullable(),
  detailArgs: aiRunDiagnosisArgsSchema.nullable(),
  /** As on `ai.run.progress` (issue #357). */
  recipientUserId: idSchema.nullable().default(null),
});

export const aiConversationCompactedPayloadSchema = z.object({
  conversationId: idSchema,
  summarizedMessages: z.number().int().nonnegative(),
  estimatedTokensBefore: z.number().int().nonnegative(),
  estimatedTokensAfter: z.number().int().nonnegative(),
});

/**
 * A requested compaction ended without a summary (issue #287). The success
 * is `ai.conversation.compacted`, the same event the automatic one sends.
 */
export const aiConversationCompactionFailedPayloadSchema = z.object({
  conversationId: idSchema,
  errorCode: aiConversationCompactionErrorSchema,
});

export const aiRunToolCallPayloadSchema = z.object({
  runId: idSchema,
  iteration: z.number().int().nonnegative(),
  toolName: z.string(),
  /**
   * `refused` is not a failure: the trust boundary declined the call and
   * nothing ran (issue #56, ADR-030). It is its own status because the two
   * mean opposite things to whoever is watching -- a failure is something that
   * went wrong, a refusal is something that worked.
   */
  status: z.enum(['started', 'succeeded', 'failed', 'refused']),
  /**
   * Compact identifier of what the call touches, e.g. `document:<id>` for
   * `exo_page_write` -- never the full argument payload. `null` when the tool
   * has no natural target (a read-only tool, or the arguments could not be
   * parsed) (issue #6).
   */
  target: z.string().nullable().default(null),
  /**
   * The page the call is about, read or written, as `document:<id>`: the
   * target when it names a page, otherwise the call's `documentId` argument.
   * What the knowledge map lights up while a run works (issue #189).
   */
  subject: z.string().nullable().default(null),
});

/**
 * A run entered a phase that produces no text of its own (issue #6).
 *
 * Deliberately carries nothing but the phase, because it goes to the whole
 * workspace: the reasoning itself travels only as `ai.run.reasoning`, to the
 * person who asked (ADR-087), and the compaction summary is not the user's
 * answer either. The point is to name the silence, not to fill it.
 */
export const aiRunPhasePayloadSchema = z.object({
  runId: idSchema,
  phase: aiRunPhaseSchema,
});

/**
 * What the model is thinking, live, for the one person who asked (issue #195,
 * ADR-087).
 *
 * The only event addressed to a person rather than a workspace: the gateway
 * delivers it to `recipientUserId`'s sockets in the run's workspace room and
 * to nobody else, because a model's working-out about somebody's question is
 * theirs, not the workspace's. It is never stored, never logged and never
 * replayed; a reload or a dropped frame loses it on purpose, so `sequence` is
 * for ordering, not for repair. `turn` counts the provider exchanges of the
 * run, so a client can keep the thinking before and after a tool call apart.
 * The worker coalesces the provider's fragments before publishing.
 */
export const aiRunReasoningPayloadSchema = z.object({
  runId: idSchema,
  recipientUserId: idSchema,
  turn: z.number().int().positive(),
  delta: z.string().min(1),
  sequence: z.number().int().positive(),
});
export type AiRunReasoningPayload = z.infer<typeof aiRunReasoningPayloadSchema>;

export const documentContentReplacedPayloadSchema = z.object({
  documentId: idSchema,
  snapshotId: idSchema,
  source: z.enum(['api', 'ai', 'import']),
});

/**
 * An external agent read a page (issue #189).
 *
 * Sent for reads that arrive with an agent session (ADR-022), so the knowledge
 * map lights them up the way it lights up the built-in AI's tool calls, which
 * already travel as `ai.run.tool_call`. Nothing is stored and nothing of the
 * content travels: the page id and the client's own label, nothing else.
 */
export const agentPageReadPayloadSchema = z.object({
  documentId: idSchema,
  clientLabel: z.string().nullable(),
});

/**
 * The end of a cover generation, either way.
 *
 * The picture itself arrives as an ordinary `document.updated`, because the
 * worker sets it through the same route a human upload takes. This event
 * exists for the other half: the page that has been showing "wird erzeugt …"
 * has to learn that it is over, and *why* when it failed.
 */
/**
 * Why a cover was not drawn, as a code the browser words in its reader's
 * language (`document.cover.generationErrors`, issue #98).
 *
 * `unavailable`: no image model is set up. `no_picture`: the model answered
 * without an image, so it most likely cannot draw. `key_refused`: the key that
 * was to pay for the picture was refused (issue #252). `key_unreadable`: the
 * workspace has a key of its own that this deployment cannot read, so nothing
 * was drawn and no other key stepped in (issue #260). `own_key_required`: the
 * deployment's key may not pay here and nobody brought one (issue #418).
 * `failed`: anything else.
 */
export const documentCoverErrorDetailSchema = z.discriminatedUnion('code', [
  z.object({ code: z.literal('unavailable') }),
  z.object({ code: z.literal('no_picture'), model: z.string() }),
  z.object({
    code: z.literal('key_refused'),
    /** `invalid` for a key OpenRouter does not accept (401), `credits` for one with no money left (402). */
    reason: z.enum(['invalid', 'credits']),
    /** Whether it was the workspace's own key. Nothing stepped in for it either way. */
    ownKey: z.boolean(),
  }),
  z.object({
    code: z.literal('key_unreadable'),
    /** Why the workspace's stored key cannot be read (issue #260); see `aiRunKeyUnreadableArgsSchema`. */
    reason: aiRunKeyUnreadableArgsSchema.shape.reason,
  }),
  z.object({ code: z.literal('own_key_required') }),
  z.object({ code: z.literal('failed') }),
]);
export type DocumentCoverErrorDetail = z.infer<typeof documentCoverErrorDetailSchema>;

export const documentCoverGeneratedPayloadSchema = z.object({
  documentId: idSchema,
  status: z.enum(['ready', 'failed']),
  /** English, for logs and older clients. Null on success. */
  error: z.string().nullable().default(null),
  /** The failure as a code. Null on success. */
  errorDetail: documentCoverErrorDetailSchema.nullable().default(null),
});

/**
 * An overview page's composition was rebuilt, or tried to be (issue #53).
 *
 * Carries no text. The page reads the composition through its own route, which
 * also carries the entries and the staleness the panel renders; an event that
 * repeated the paragraph would be a second copy able to disagree with it.
 *
 * `unchanged` is the common case and still travels: it is what turns the
 * "wird aktualisiert …" state off after a refresh that found nothing to do.
 */
export const documentOverviewUpdatedPayloadSchema = z.object({
  documentId: idSchema,
  status: z.enum(['ready', 'unchanged', 'failed']),
  /** English, for logs and older clients. Null unless it failed. */
  error: z.string().nullable().default(null),
  /** The failure as a code (`overviewErrorDetailSchema`). Null unless it failed. */
  errorDetail: overviewErrorDetailSchema.nullable().default(null),
});

/**
 * A comment appeared, changed or was resolved (issue #18).
 *
 * The whole comment travels, not just its id: the panel would otherwise refetch
 * the page's threads for every keystroke somebody else finishes, and a comment
 * is small. `comment.deleted` carries no comment because there is none left, so
 * it names the thread instead.
 */
export const commentEventPayloadSchema = z.object({
  documentId: idSchema,
  comment: commentSchema,
});

export const commentDeletedPayloadSchema = z.object({
  documentId: idSchema,
  commentId: idSchema,
  /** Root of the thread it belonged to, or its own id when it *was* the root. */
  threadId: idSchema,
});

/**
 * Pages that no longer exist. Unlike `document.archived` this cannot carry a
 * summary: there is nothing left to summarize, so it names ids only. Every one
 * of them is gone, the first is the page the caller asked about.
 */
export const documentDeletedPayloadSchema = z.object({
  documentId: idSchema,
  documentIds: z.array(idSchema),
});

/**
 * A build changed state (issue #44, ADR-026).
 *
 * Carries the status rather than the whole job: the dialog that is watching
 * refetches the job when this lands, and a build's log can be tens of kilobytes
 * that nobody looking at a progress line has asked for.
 */
export const renderJobUpdatedPayloadSchema = z.object({
  jobId: idSchema,
  documentId: idSchema.nullable(),
  status: renderJobStatusSchema,
  /**
   * The code the worker stored, null unless the build failed. A code and not a
   * sentence: a socket event has many readers and no single language
   * (ADR-062), so whoever shows it looks the sentence up.
   */
  errorCode: z.string().nullable().default(null),
});
export type RenderJobUpdatedPayload = z.infer<typeof renderJobUpdatedPayloadSchema>;

/**
 * A project's file tree was rebuilt from its Yjs state (issue #43, ADR-027).
 *
 * Carries the paths rather than the contents: what the file tree in the browser
 * needs is which paths exist now, and the open editor already has the text over
 * its own socket.
 */
export const projectFilesChangedPayloadSchema = z.object({
  projectId: idSchema,
  paths: z.array(z.string()),
});
export type ProjectFilesChangedPayload = z.infer<typeof projectFilesChangedPayloadSchema>;

/**
 * A project build changed state (issue #43, ADR-027).
 *
 * Same shape and same reason as `render.job.updated`: whoever is watching
 * refetches, because a TeX log is not something a progress line asked for.
 */
export const projectBuildUpdatedPayloadSchema = z.object({
  buildId: idSchema,
  projectId: idSchema.nullable(),
  status: projectBuildStatusSchema,
  /**
   * The code the worker stored, null unless the build failed. A code and not a
   * sentence: a socket event has many readers and no single language
   * (ADR-062), so whoever shows it looks the sentence up.
   */
  errorCode: z.string().nullable().default(null),
});
export type ProjectBuildUpdatedPayload = z.infer<typeof projectBuildUpdatedPayloadSchema>;

/**
 * A saved query was created, edited, reordered or deleted (issue #74).
 *
 * Only the id and what happened travel: a smart view is an entry in everybody's
 * navigation, so the other browsers have to re-read the list, and the list is
 * the thing they have to re-read rather than one row of it. The definition
 * itself is deliberately not in the payload -- it would put a workspace's
 * stored questions on a socket every member is on, for no gain over the read
 * they are about to do anyway.
 */
export const savedQueryChangedPayloadSchema = z.object({
  savedQueryId: idSchema,
  action: z.enum(['created', 'updated', 'deleted']),
});
export type SavedQueryChangedPayload = z.infer<typeof savedQueryChangedPayloadSchema>;

/**
 * A work item was created, changed or deleted (issue #138).
 *
 * The id and what happened, no content: every member of the workspace is on
 * this socket, and an open list or detail view re-reads what it shows.
 */
export const workItemChangedPayloadSchema = z.object({
  workItemId: idSchema,
  action: z.enum(['created', 'updated', 'deleted']),
});
export type WorkItemChangedPayload = z.infer<typeof workItemChangedPayloadSchema>;

/**
 * An eval case or an eval run changed, or one of its attempts moved on (issue
 * #146). Ids only, like every event here: an open list or comparison re-reads.
 */
export const evalChangedPayloadSchema = z.object({
  evalCaseId: idSchema.nullable(),
  evalRunId: idSchema.nullable(),
  action: z.enum(['created', 'updated', 'deleted', 'attempt_settled']),
});
export type EvalChangedPayload = z.infer<typeof evalChangedPayloadSchema>;

/**
 * Attention items were raised or settled (issue #139).
 *
 * Ids only. The browser re-reads its inbox and the count beside it; who an
 * item is for is answered by that read, not by the event, because everybody in
 * the workspace is on this socket.
 */
export const attentionChangedPayloadSchema = z.object({
  attentionItemIds: z.array(idSchema),
  /**
   * `released`: still open, but no longer holding the chat that raised it
   * (issue #400). `call_ended`: an approved call it settled ended, and what
   * became of it is on its resolution (issue #441).
   */
  action: z.enum(['raised', 'settled', 'released', 'call_ended']),
});
export type AttentionChangedPayload = z.infer<typeof attentionChangedPayloadSchema>;

/**
 * A proposal was started, handed in, decided or discarded (issue #141). Ids
 * only; the list and the open changeset re-read.
 */
export const changesetChangedPayloadSchema = z.object({
  changesetId: idSchema,
  action: z.enum(['created', 'updated', 'submitted', 'decided', 'deleted']),
});
export type ChangesetChangedPayload = z.infer<typeof changesetChangedPayloadSchema>;

/**
 * A grant on a page was handed out, altered or withdrawn (issue #103).
 *
 * The one event type in this list that never reaches a socket. It is written
 * to the outbox and read by the dispatcher, which turns it into the mail that
 * tells the recipient their access changed; broadcasting it to the workspace
 * room would tell every member who holds which page, which is a question the
 * share list already answers to the people allowed to ask it.
 *
 * It carries ids and what happened, never an address and never a title. Who
 * the grantee is by mail, and whether their account still exists, is looked up
 * when the mail is enqueued -- minutes later, and therefore from the state
 * that holds then rather than the state that held at the request.
 *
 * `PUBLIC_LINK` grants write no event at all: a link has nobody to tell.
 */
export const documentShareChangedPayloadSchema = z.object({
  shareId: idSchema,
  documentId: idSchema,
  granteeId: idSchema,
  /** Who did it, so the mail can name them. */
  actorId: idSchema,
  change: z.enum(['granted', 'changed', 'revoked']),
});
export type DocumentShareChangedPayload = z.infer<typeof documentShareChangedPayloadSchema>;

/**
 * An automation reached a final failure its owner has to hear about
 * (issue #107).
 *
 * Two event types share this payload, and neither ever reaches a socket: the
 * worker writes them to the outbox in the same transaction as the state change,
 * and the dispatcher turns them into the mail. `automation.disabled` is the
 * rule switching itself off after `automations.maxConsecutiveFailures`;
 * `automation.run.failed` is the first failure of a scheduled rule's streak,
 * because a scheduled run is the one nobody is watching when it breaks.
 *
 * Ids and a reason from a closed list, never the error text: the run log
 * keeps that, behind the deployment's own sign-in.
 */
export const automationFailurePayloadSchema = z.object({
  ruleId: idSchema,
  runId: idSchema,
  reason: automationFailureReasonSchema,
  /** The streak at the moment of the event, so the mail can say how many. */
  failures: z.number().int().min(1),
});
export type AutomationFailurePayload = z.infer<typeof automationFailurePayloadSchema>;

/**
 * The event types that are written to the outbox for a follow-up job and never
 * travel to a socket (issues #103, #107, #220). Each names a person by id and
 * says something about them (who holds which page, whose rule broke), which is
 * the business of the mail the dispatcher sends and not of everybody in the
 * workspace room. Nothing publishes them to the event bus today; the gateway
 * refuses them all the same, so a publisher added later cannot change that by
 * accident.
 */
export const OUTBOX_ONLY_EVENT_TYPES = [
  'document.share.changed',
  'automation.disabled',
  'automation.run.failed',
] as const satisfies readonly ApplicationEventType[];

/** Whether an event of this type may be delivered to a realtime socket at all. */
export function isRealtimeDeliverable(type: ApplicationEventType): boolean {
  return !(OUTBOX_ONLY_EVENT_TYPES as readonly ApplicationEventType[]).includes(type);
}

/**
 * What `workspace.updated` says: which workspace changed, and nothing about
 * it (issue #220). The browser re-reads the workspace through its own route,
 * which answers with the reader's own role; a payload carrying the workspace
 * would carry the role of whoever caused the change to every member.
 */
export const workspaceUpdatedPayloadSchema = z.object({
  workspace: workspaceSchema.pick({ id: true }),
});

export const applicationEventSchema = z.discriminatedUnion('type', [
  envelope('workspace.updated', workspaceUpdatedPayloadSchema),
  envelope('document.created', z.object({ document: documentSummarySchema })),
  envelope('document.updated', z.object({ document: documentSummarySchema })),
  envelope('document.moved', documentMovedPayloadSchema),
  envelope('document.archived', z.object({ document: documentSummarySchema })),
  envelope('document.restored', z.object({ document: documentSummarySchema })),
  envelope('document.deleted', documentDeletedPayloadSchema),
  envelope('document.materialized', documentMaterializedPayloadSchema),
  envelope('job.progress', jobProgressPayloadSchema),
  envelope('job.completed', jobResultPayloadSchema),
  envelope('job.failed', jobFailurePayloadSchema),
  envelope('ai.run.progress', aiRunProgressPayloadSchema),
  envelope('ai.run.completed', aiRunCompletedPayloadSchema),
  envelope('ai.run.failed', aiRunFailedPayloadSchema),
  envelope('database.property.changed', databaseChangedPayloadSchema),
  envelope('database.view.changed', databaseChangedPayloadSchema),
  envelope('database.row.updated', databaseRowUpdatedPayloadSchema),
  envelope('database.ai_fill.changed', databaseAiFillChangedPayloadSchema),
  envelope('ai.conversation.compacted', aiConversationCompactedPayloadSchema),
  envelope('ai.conversation.compaction_failed', aiConversationCompactionFailedPayloadSchema),
  envelope('ai.run.tool_call', aiRunToolCallPayloadSchema),
  envelope('ai.run.phase', aiRunPhasePayloadSchema),
  envelope('ai.run.reasoning', aiRunReasoningPayloadSchema),
  envelope('document.content.replaced', documentContentReplacedPayloadSchema),
  envelope('document.cover.generated', documentCoverGeneratedPayloadSchema),
  envelope('document.overview.updated', documentOverviewUpdatedPayloadSchema),
  envelope('comment.created', commentEventPayloadSchema),
  envelope('comment.updated', commentEventPayloadSchema),
  envelope('comment.resolved', commentEventPayloadSchema),
  envelope('comment.deleted', commentDeletedPayloadSchema),
  envelope('render.job.updated', renderJobUpdatedPayloadSchema),
  envelope('project.files.changed', projectFilesChangedPayloadSchema),
  envelope('project.build.updated', projectBuildUpdatedPayloadSchema),
  envelope('saved-query.changed', savedQueryChangedPayloadSchema),
  envelope('document.share.changed', documentShareChangedPayloadSchema),
  envelope('automation.disabled', automationFailurePayloadSchema),
  envelope('automation.run.failed', automationFailurePayloadSchema),
  envelope('work-item.changed', workItemChangedPayloadSchema),
  envelope('attention.changed', attentionChangedPayloadSchema),
  envelope('changeset.changed', changesetChangedPayloadSchema),
  envelope('agent.page.read', agentPageReadPayloadSchema),
  envelope('eval.changed', evalChangedPayloadSchema),
]);
export type ApplicationEvent = z.infer<typeof applicationEventSchema>;

/** Narrowed helper type for a single event kind. */
export type ApplicationEventOf<TType extends ApplicationEventType> = Extract<
  ApplicationEvent,
  { type: TType }
>;

// --------------------------------------------------------------------------
// Client -> server messages
// --------------------------------------------------------------------------

export const REALTIME_SOCKET_PATH = '/realtime';
export const REALTIME_EVENT_NAME = 'exocortex.event';

export const subscribeWorkspaceMessageSchema = z.object({
  workspaceId: idSchema,
});
export type SubscribeWorkspaceMessage = z.infer<typeof subscribeWorkspaceMessageSchema>;

export const unsubscribeWorkspaceMessageSchema = subscribeWorkspaceMessageSchema;
export type UnsubscribeWorkspaceMessage = z.infer<typeof unsubscribeWorkspaceMessageSchema>;

/**
 * Asks for the events of one page, for a reader who is no member of its
 * workspace and reached the page through a grant (issue #315, ADR-044).
 *
 * The workspace room is refused to such a reader, because it carries every
 * page's events. This subscription carries a short list of event types, and
 * only for a page the grant reaches; the gateway asks the database again
 * before every delivery, so a withdrawn grant stops the next event rather
 * than the next connection.
 */
export const subscribePageMessageSchema = z.object({
  documentId: idSchema,
});
export type SubscribePageMessage = z.infer<typeof subscribePageMessageSchema>;

/**
 * The pages an event is about, for delivery to page subscriptions (issue
 * #315). An event type absent here is never delivered to one, whatever page
 * it names: the list is an allowlist on purpose, because a type added later
 * (a page created below, a comment, a run) may carry titles or text of pages
 * a grant does not reach, and has to be judged before it travels this way.
 *
 * The three database events carry ids and nothing else. A row's values reach
 * whoever may read the database, `PAGE_ONLY` included (issue #264), and
 * whoever may read the row page itself, which is why a row change names both.
 * A column or a view names its database alone: a reader holding only a row
 * learns of a new column on the next read.
 */
export function pageSubscriptionSubjects(event: ApplicationEvent): string[] {
  switch (event.type) {
    case 'database.row.updated':
      return [event.payload.documentId, event.payload.rowId];
    case 'database.property.changed':
    case 'database.view.changed':
      return [event.payload.documentId];
    default:
      return [];
  }
}

export const subscriptionAckSchema = z.object({
  ok: z.literal(true),
  room: z.string(),
});

export const subscriptionErrorSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
  message: z.string(),
});

export const subscriptionResultSchema = z.union([subscriptionAckSchema, subscriptionErrorSchema]);
export type SubscriptionResult = z.infer<typeof subscriptionResultSchema>;

/** Room naming is server-owned; clients never send raw room names. */
export function workspaceRoom(workspaceId: string): string {
  return `workspace:${workspaceId}`;
}

export function userRoom(userId: string): string {
  return `user:${userId}`;
}
