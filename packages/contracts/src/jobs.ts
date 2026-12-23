import { z } from 'zod';

import { automationRunOriginSchema, automationTriggerSchema } from './automations';
import { aiAutoFillTriggerSchema } from './database-ai-fill';
import { SEARCH_SHADOW_TOP_K, searchShadowCandidateSchema } from './decisions';
import { DEFAULT_LOCALE, localeSchema } from './locale';
import { mailMessageSchema, mailRecipientSchema } from './mail';
import { idSchema } from './primitives';
import { pushNotificationKindSchema } from './push';
import { SEARCH_ANSWER_MAX_CHARS, SEARCH_ANSWER_MAX_SOURCES } from './search-answer';

/**
 * Queue names. Kept in the contracts package so producers (API, collaboration
 * server) and consumers (worker) cannot drift apart.
 */
export const QUEUE_NAMES = {
  documentMaterialization: 'document-materialization',
  searchIndexing: 'search-indexing',
  ai: 'ai',
  maintenance: 'maintenance',
  attachmentText: 'attachment-text',
  documentCover: 'document-cover',
  documentOverview: 'document-overview',
  calendarSync: 'calendar-sync',
  memoryCapture: 'memory-capture',
  memoryConsolidate: 'memory-consolidate',
  entityRescan: 'entity-rescan',
  automation: 'automation',
  render: 'render',
  projectBuild: 'project-build',
  push: 'push',
  mail: 'mail',
  workflow: 'workflow',
  conversationCompaction: 'conversation-compaction',
  conversationTitle: 'conversation-title',
  pageIconSuggestion: 'page-icon-suggestion',
  searchAnswer: 'search-answer',
  imageGeneration: 'image-generation',
  databaseAiFill: 'database-ai-fill',
  notionImport: 'notion-import',
  decisionShadow: 'decision-shadow',
  accountExport: 'account-export',
  accountDeletion: 'account-deletion',
  channelInbound: 'channel-inbound',
  channelDelivery: 'channel-delivery',
  transcription: 'transcription',
  approvedCall: 'approved-call',
  /** The one maintenance sweep with a lane of its own, see `EMBEDDING_BACKFILL_TASK`. */
  embeddingBackfill: 'embedding-backfill',
} as const;

export const queueNameSchema = z.enum([
  QUEUE_NAMES.documentMaterialization,
  QUEUE_NAMES.searchIndexing,
  QUEUE_NAMES.ai,
  QUEUE_NAMES.maintenance,
  QUEUE_NAMES.attachmentText,
  QUEUE_NAMES.documentCover,
  QUEUE_NAMES.documentOverview,
  QUEUE_NAMES.calendarSync,
  QUEUE_NAMES.memoryCapture,
  QUEUE_NAMES.memoryConsolidate,
  QUEUE_NAMES.entityRescan,
  QUEUE_NAMES.automation,
  QUEUE_NAMES.render,
  QUEUE_NAMES.projectBuild,
  QUEUE_NAMES.push,
  QUEUE_NAMES.mail,
  QUEUE_NAMES.workflow,
  QUEUE_NAMES.conversationCompaction,
  QUEUE_NAMES.conversationTitle,
  QUEUE_NAMES.pageIconSuggestion,
  QUEUE_NAMES.searchAnswer,
  QUEUE_NAMES.imageGeneration,
  QUEUE_NAMES.databaseAiFill,
  QUEUE_NAMES.notionImport,
  QUEUE_NAMES.decisionShadow,
  QUEUE_NAMES.accountExport,
  QUEUE_NAMES.accountDeletion,
  QUEUE_NAMES.channelInbound,
  QUEUE_NAMES.channelDelivery,
  QUEUE_NAMES.transcription,
  QUEUE_NAMES.approvedCall,
  QUEUE_NAMES.embeddingBackfill,
]);
export type QueueName = z.infer<typeof queueNameSchema>;

/** Every job payload carries a correlation identifier for traceability. */
const jobBase = z.object({
  correlationId: z.string().min(1),
  /**
   * W3C trace context of whoever enqueued the job (issue #57).
   *
   * It travels in the payload for the same reason the correlation id does:
   * BullMQ has no header of its own, and a trace that stops at the queue
   * answers none of the questions a queue raises. Optional, because a job
   * enqueued while tracing is off has no parent to name, and because the jobs
   * already in Redis when this shipped have none either.
   */
  traceparent: z.string().min(1).max(200).optional(),
});

export const materializeDocumentJobSchema = jobBase.extend({
  documentId: idSchema,
  workspaceId: idSchema,
  /**
   * Yjs state vector clock captured when the job was enqueued. The handler skips
   * work when the stored content is already at least this fresh, which makes
   * repeated jobs idempotent.
   */
  yjsUpdatedAt: z.number().int().nonnegative(),
  reason: z.enum(['collaboration_store', 'import', 'restore', 'manual']),
});
export type MaterializeDocumentJob = z.infer<typeof materializeDocumentJobSchema>;

export const indexDocumentJobSchema = jobBase.extend({
  documentId: idSchema,
  workspaceId: idSchema,
  reason: z.enum([
    'materialized',
    'title_changed',
    'description_changed',
    'archived',
    'restored',
    'deleted',
    'manual',
    /**
     * An attachment of this page finished, or failed, a text extraction
     * (issue #101). The page's own content did not change, but what is findable
     * about it did.
     */
    'attachment_text',
    /**
     * The page's passages were embedded before a passage carried the heading
     * it sits under (issue #118). Nothing about the page changed; this write
     * adds the address and pays no model call.
     */
    'passage_anchors',
    /**
     * The page was indexed before the projection kept a map from text to
     * blocks (issue #280). Nothing about the page changed; this write adds the
     * map, and the unchanged text costs no embedding call.
     */
    'block_map',
  ]),
});
export type IndexDocumentJob = z.infer<typeof indexDocumentJobSchema>;

export const aiRunJobSchema = jobBase.extend({
  runId: idSchema,
  workspaceId: idSchema,
  userId: idSchema,
});
export type AiRunJob = z.infer<typeof aiRunJobSchema>;

export const maintenanceJobSchema = jobBase.extend({
  task: z.enum([
    'prune-snapshots',
    'dispatch-outbox',
    'vacuum-search-index',
    'collect-orphaned-covers',
    'reap-stale-ai-runs',
    /**
     * Hands out the comment mail people have collected (issue #106, ADR-053).
     * Runs every minute and is a no-op unless somebody has switched comment
     * mail on, which nobody has by default. Both modes go through it: the
     * difference between `IMMEDIATE` and `DAILY_DIGEST` is when an entry
     * counts as due, not which code sends it.
     */
    'send-comment-digests',
    /**
     * Re-points the reference index after a page appeared, was renamed or
     * changed workspace. Needs `documentId`; without one it does nothing,
     * because there is no title to resolve against (issue #19).
     */
    'resolve-document-links',
    /**
     * Extracts references from content rows the index has never seen, in small
     * batches. Repeatable, and a no-op once every row is marked.
     */
    'backfill-document-links',
    /**
     * Re-points references that are stored as unresolved although the page
     * they name exists.
     *
     * `resolve-document-links` reacts to an event and can only see the state
     * at the moment it runs: during a bulk import, a target page appears
     * before the pages referencing it have been materialized, so its event
     * finds nothing to attach, and no later event ever revisits those rows.
     * This is the sweep underneath, and a no-op once every reference that can
     * resolve has.
     */
    'repair-document-links',
    /**
     * Takes a `SCHEDULED` `DocumentSnapshot` of every page somebody typed into since
     * its last snapshot, gated by `activity.editSessionSnapshotsEnabled`
     * (issue #20). What lets the Aktivität tab show a real session range
     * ("14:20-14:45") instead of the single point `Document.updatedAt` alone
     * carries.
     */
    'snapshot-active-documents',
    /**
     * Embeds documents the semantic index has never seen under the configured
     * model, in small batches. Repeatable, a no-op while `search.semanticEnabled`
     * is off, and how a deployment that switches semantic search on catches up
     * with the pages it already has (issue #34, AP4).
     */
    'backfill-embeddings',
    /**
     * Re-indexes the pages whose attachment text is newer than their search
     * projection (issue #101).
     *
     * The extraction enqueues a re-index itself, so this exists for the two
     * cases that never enqueued one: every attachment read before the search
     * projection learned to carry attachment text, and any page whose
     * re-index was lost. A no-op once every projection is at least as new as
     * the attachments under it.
     */
    'backfill-attachment-search-text',
    /**
     * Re-indexes the pages whose passage vectors carry no heading yet
     * (issue #118).
     *
     * Every index writes the headings from now on, so this is for the
     * passages written before they travelled at all. It costs no model call:
     * the passage text is unchanged, so the re-index updates the anchor and
     * leaves the vector alone. A no-op once no passage is owed one, which is
     * what tells the two meanings of an absent heading apart.
     */
    'backfill-passage-anchors',
    /**
     * Re-indexes the pages whose search projection has no block map yet
     * (issue #280), so a keyword hit on them can name its block. Ordinary
     * re-indexing in batches, a no-op once every page has one: `NULL` is what
     * "still owed" looks like, and a page with nothing to locate stores an
     * empty map.
     */
    'backfill-search-block-map',
    /**
     * Indexes the rest of long attachments as passages of their own (issue
     * #387, ADR-112): the pages whose files hold more text than the search
     * projection's budget and that have no passages yet, a few per run, by
     * ordinary re-indexing. Also drops the passages of files that were
     * deleted or moved off their page. A no-op once every long file has its
     * passages.
     */
    'backfill-attachment-search-passages',
    /**
     * Deletes session notes in the memory workspace that are older than
     * `memory.retentionDays`. Off while that is zero. Never touches the project
     * pages the notes hang under, and never another workspace (ADR-019).
     */
    'prune-memories',
    /**
     * Deletes invitations that are long past their expiry and were never
     * redeemed (issue #3). Accepted ones stay: they are the record of where an
     * account came from, and that is worth keeping.
     */
    'prune-invitations',
    /**
     * Deletes OAuth clients that open registration produced and nothing ever
     * used (issue #421): registered anonymously more than a week ago, never
     * consented to, never given a token. A client a person connected,
     * registered in a session or switched off stays.
     */
    'prune-oauth-clients',
    /**
     * Cleans up the native apps' sign-in (issue #437, ADR-138): ends a
     * device whose refresh tokens all ran out, deletes expired access and
     * refresh tokens, codes a day after they expired, and revoked devices
     * after 90 days. Batched; logs counts only.
     */
    'prune-app-sign-ins',
    /**
     * Deletes upload tickets a day after they expired (ADR-064), and the
     * download tickets with them (issue #204). A ticket is a ten-minute
     * address, used or not; the file it produced or handed out does not
     * depend on it and stays.
     */
    'prune-upload-tickets',
    /**
     * Deletes messages between agents whose `expiresAt` has passed (issue #51,
     * ADR-047). Unconditional and hourly: a message's expiry is part of what
     * the mailbox promises, not a retention setting somebody switches on.
     */
    'prune-agent-messages',
    /**
     * Finds the projects whose memory holds notes nobody has consolidated yet
     * and hands each one to the `memory-consolidate` queue (issue #46). The
     * fan-out only: the model call and the writing happen there, because this
     * sweep has neither an AI provider nor an API client.
     */
    'consolidate-memories',
    /**
     * Lowers the confidence of facts nobody has confirmed lately and archives
     * the ones that fall through `memory.factConfidenceFloor` (issue #46).
     * A fact does not expire on a birthday, it gets quieter; this is the sweep
     * that turns the volume down.
     */
    'decay-memory-facts',
    /**
     * Refreshes the endpoint snapshot of the registered OpenRouter models: who
     * serves each of them, with what context window, output limit and price
     * (issue #68, ADR-032). Resolves `latest` aliases again on the way, so a
     * moved alias is noticed without a deployment. A model whose snapshot
     * cannot be refreshed keeps the one it has.
     */
    'sync-ai-model-routes',
    /**
     * Empties `messages` and `resultText` on AI runs older than
     * `ai.runPayloadRetentionDays` and marks them `payloadsPrunedAt`
     * (issue #10). Off while that setting is zero. The usage columns are left
     * alone: the point is to keep the statistics affordable, not to forget
     * that the run happened.
     */
    'prune-ai-run-payloads',
    /**
     * Removes agent write journal rows, and the sessions left holding none,
     * once they are older than `agents.journalRetentionDays` (issue #49).
     * Off while that setting is zero. The snapshots the rows point at are not
     * touched: they age out on the snapshot schedule, and a page's own history
     * must not shorten because the agent bookkeeping around it did.
     */
    'prune-agent-journal',
    /**
     * Deletes automation runs older than `automations.runRetentionDays`
     * (issue #50). Off while that is zero. The rules themselves are never
     * touched: what ages out is the record of what they did, and a rule with
     * no recent runs is a rule that had nothing to do.
     */
    'prune-automation-runs',
    /**
     * Fires every automation rule whose schedule has come due, and works out
     * when it is due next (issue #73). The clock's half of ADR-024: the outbox
     * dispatcher above sees changes and this one sees the time, and both end in
     * the same `automation` queue with the same run log underneath.
     *
     * Runs every minute, which is also the finest a schedule can be. A minute
     * costs one indexed query over `nextRunAt` when nothing is due, which is
     * what it finds on a deployment with no scheduled rules.
     */
    'run-due-automations',
    /**
     * Keeps workflow runs moving (issue #161, ADR-076): starts the workflows
     * whose schedule has come due, recovers node attempts whose worker
     * vanished (an expired lease), hands back attempts and runs whose next
     * job was lost, wakes attempts waiting on a timer, and times out runs
     * past their lifetime. Every minute; a deployment without workflows pays
     * for a handful of indexed queries that find nothing.
     */
    'sweep-workflow-runs',
    /**
     * Closes builds whose worker never came back and deletes finished ones
     * older than `render.jobRetentionDays` (issue #44, ADR-026). The PDFs they
     * produced are ordinary attachments and are never touched.
     */
    'reap-render-jobs',
    /**
     * The same two jobs for project builds (issue #43, ADR-027): closes builds
     * whose worker never came back, and deletes finished ones older than
     * `projects.buildRetentionDays`. The PDFs and SyncTeX maps they produced
     * are ordinary attachments and are never touched.
     */
    'reap-project-builds',
    /**
     * Raises the attention item a failed run behind a work item owes (issue
     * #139, ADR-067): the run ended, the work did not, and somebody has to
     * decide between another attempt and giving up. A sweep rather than a
     * hook in each of the places a run can fail, because there are several
     * of them and the reapers are among them; deduplicated by the run's id.
     */
    'raise-run-failure-attention',
    /**
     * Records where the work stood when a run behind an open work item ended
     * unfinished (issue #142, ADR-069), carrying the last recorded state
     * forward so a later run -- on another provider, if this one ran out --
     * starts from it. A sweep for the same reason as the one above, and
     * deduplicated by a partial unique index over the run's id.
     */
    'checkpoint-interrupted-runs',
    /**
     * Settles approvals of refused calls that nobody answered within their
     * day, or whose chat is gone (issue #427, ADR-141), as obsolete: an
     * approval of a call is never given late. Every ten minutes; one indexed
     * query while nothing waits.
     */
    'expire-call-approvals',
    /**
     * Hands every content row whose derived data is behind its canonical Yjs
     * state back to the materialization queue, in small batches.
     *
     * Materialization is enqueued by whoever wrote the state, and an enqueue
     * that is lost is lost silently: the page keeps its old Markdown, plain
     * text and reference index for ever, and nothing reads those more than the
     * search index and the built-in AI's page context. This is the sweep that
     * notices. It is a no-op once every row has caught up, and the
     * materialization job skips a row that is already current, so a duplicate
     * costs one query.
     */
    'rematerialize-stale-content',
    /**
     * Hands every overview page whose composition is behind its children back
     * to the `document-overview` queue, in small batches (issue #53, ADR-028).
     *
     * The same net `rematerialize-stale-content` is under materialization, and
     * for the same reason: a refresh is enqueued by whoever changed a page, and
     * an enqueue lost in silence leaves an overview describing a tree that has
     * moved on. A run costs one indexed query while nothing is behind, and the
     * job itself does nothing when the input hash is unchanged.
     */
    'refresh-stale-overviews',
    /**
     * Screens the files whose text was read before the screening existed,
     * and retries a screening that failed a day ago (ADR-096). A file stays
     * foreign until it is screened, so this only makes trust arrive sooner.
     */
    'screen-attachments',
    /**
     * Hands the PDFs waiting for a failed text engine back to the extraction
     * queue once their next attempt is due (issue #384). Every minute, and
     * one indexed query while nothing waits.
     */
    'retry-waiting-attachments',
    /**
     * Has the pictures on pages described where the workspace switched it on,
     * a few per run, and re-indexes the pages whose search text and
     * descriptions disagree, which is also how switching it off takes effect
     * (issue #463, ADR-155).
     */
    'describe-pictures',
    /**
     * Tells the admins at once about a model the subscription does not cover
     * (once per model and day) and a model nobody serves any more (once until
     * it answers again), from the `ops_event` rows (issue #385). Every
     * minute, two indexed queries while nothing happened.
     */
    'notify-operations',
    /**
     * The admins' daily summary of the operational events that are not worth
     * waking anybody for: subscription answers OpenRouter served instead, and
     * failed memory jobs (issue #385). Sent only when there was any.
     */
    'send-operations-digest',
    /** Deletes operational events and notices older than 90 days (issue #385). */
    'prune-operations',
    /**
     * Deletes tool usage days older than 400 days (issue #402, ADR-125):
     * long enough to compare a month with the same month a year before.
     */
    'prune-tool-usage',
    /**
     * Deletes decision shadow records older than 180 days (issue #108,
     * ADR-127): an evaluation is read within weeks, and ids and numbers are
     * all a record holds.
     */
    'prune-decision-records',
    /**
     * Deletes the archives of personal data exports once they expire, and
     * closes an export whose worker never came back (issue #150, ADR-128).
     * The row stays as a receipt without its file until it is a month old.
     */
    'prune-account-exports',
    /**
     * Queues every account deletion whose grace period is over, and every one
     * whose worker stopped or that failed and may be tried again (issue #150,
     * ADR-131). The job itself claims the row, so queueing twice is harmless.
     */
    'run-account-deletions',
    /**
     * Applies the deployment's retention periods (issue #150 stage 3,
     * ADR-132): expired sessions and verification values, revoked or expired
     * credentials and shares, the audit log, account deletion receipts,
     * processed outbox rows, AI run timelines, inactive chats, the trash and
     * the rows of deleted files, each by its own `retention.*` setting. Every
     * one defaults to 0, which skips it, so the default deletes nothing.
     */
    'apply-retention',
    /**
     * Keeps the messaging channels moving and small (issue #211, ADR-134):
     * queues a received message whose job was lost, settles one whose
     * processing stopped halfway, posts the messages waiting behind a run
     * that ended without saying so, and deletes processed messages,
     * deliveries, expired pairing codes and old channel events.
     */
    'sweep-channels',
    /**
     * Tells a linked chat that a question or an approval waits for its person
     * (issue #211, ADR-135), once per item, as a title and a link; and starts
     * the typing indicator again for a run asked over a channel whose chain
     * of indicator jobs was lost.
     */
    'notify-channel-attention',
  ]),
  /** Optional scope; `null` means all workspaces. */
  workspaceId: idSchema.nullable().default(null),
  /** Optional scope for tasks that act on a single page. */
  documentId: idSchema.nullable().default(null),
});
export type MaintenanceJob = z.infer<typeof maintenanceJobSchema>;

/**
 * The sweep that asks a model for vectors runs on the `embedding-backfill`
 * queue (issue #156). The maintenance queue does one thing at a time and
 * dispatches the outbox, so a slow model there held up every event.
 */
export const EMBEDDING_BACKFILL_TASK = 'backfill-embeddings' satisfies MaintenanceJob['task'];

export const attachmentTextJobSchema = jobBase.extend({
  attachmentId: idSchema,
  workspaceId: idSchema,
  /**
   * `forced` is the one reason that is allowed to skip the `READY` idempotency
   * guard in the worker (issue #2): every other reason leaves an already
   * extracted attachment alone. `screen` extracts nothing: it asks the
   * screening question of the text the row already has (ADR-096), after a
   * person corrected it or for a row from before the screening existed.
   * `describe` is for a picture, which has no text: it asks the vision model
   * what the picture shows, for the search (issue #463, ADR-155).
   */
  reason: z.enum(['upload', 'requested', 'retry', 'forced', 'screen', 'describe']),
});
export type AttachmentTextJob = z.infer<typeof attachmentTextJobSchema>;

/**
 * Drawing a page cover from a prompt.
 *
 * Carries the requesting user because the worker acts strictly as that human:
 * it mints a service token for them and uploads the finished image through the
 * ordinary cover route, so a generated cover passes exactly the permission
 * checks an uploaded one does (ADR-014).
 */
export const documentCoverJobSchema = jobBase.extend({
  documentId: idSchema,
  /** The page's workspace: where the cover is installed and announced. */
  workspaceId: idSchema,
  /**
   * The workspace that pays, when it is not the page's (issue #264): the
   * reader's own, for somebody who reached the page only through a share. Its
   * key draws the picture, its settings decide whether one may be drawn, and
   * its usage records the `ai_run`. Absent means the page's workspace, which
   * is also how every job enqueued before this field existed reads.
   */
  billingWorkspaceId: idSchema.optional(),
  userId: idSchema,
  /**
   * The finished prompt. Longer than a person's 1000 characters, because the
   * page context the API adds on request (issue #224) is part of it.
   */
  prompt: z.string().trim().min(1).max(2_500),
  /**
   * Who asked (issue #406, stage 3): a person, whose own connection may pay,
   * or an overview page offering itself a cover, which nobody asked for in
   * person and which the workspace or the deployment pays, never the last
   * editor named in `userId`. Absent means a person, which is how every job
   * enqueued before this field existed reads.
   */
  requestedBy: z.enum(['person', 'overview']).optional(),
});
export type DocumentCoverJob = z.infer<typeof documentCoverJobSchema>;

/**
 * Refreshing one page's derived text (issue #53, ADR-028).
 *
 * One job is one page and does both halves of its `DocumentDigest` row: the
 * summary the overview above it quotes, and, when the page is an overview
 * itself, the paragraph it opens with. They share a job because they share a
 * model call.
 *
 * Carries no user. Nothing here is written through the REST API: a digest is a
 * derived projection beside the page, the same kind of row materialization and
 * the search index write directly (ADR-028). The one act that does need a human
 * is the cover, and that goes through the cover job, which has one.
 *
 * `depth` bounds the walk up the tree. A composition changes the page's own
 * summary, which changes its parent's input, and the chain has to stop
 * somewhere even if the tree has a cycle nothing else noticed.
 */
export const documentOverviewJobSchema = jobBase.extend({
  documentId: idSchema,
  workspaceId: idSchema,
  reason: z.enum(['page_changed', 'child_changed', 'marked', 'requested', 'cascade', 'sweep']),
  /** Recomposes even when the input hash says nothing changed. The button. */
  force: z.boolean().default(false),
  depth: z.number().int().min(0).max(16).default(0),
});
export type DocumentOverviewJob = z.infer<typeof documentOverviewJobSchema>;

/**
 * One pass over the calendar links of one account, or of every account.
 *
 * Deliberately carries no user: which human the sync acts as is a property of
 * the account (`CalendarAccount.userId`), because this job runs from a
 * repeatable schedule that has no user context. Rows are still written through
 * the REST API with a service token minted for that human, so a mirrored
 * appointment passes exactly the permission checks a hand-typed one does
 * (ADR-014). There is no privileged path into the domain, not even for a
 * background sync.
 */
export const calendarSyncJobSchema = jobBase.extend({
  /** Null means every enabled account. */
  accountId: idSchema.nullable().default(null),
  /**
   * `discover` refreshes the collection list and provisions missing mirror
   * databases; `pull` only reads objects into existing links. Kept apart because
   * discovery creates documents and should not run every five minutes.
   *
   * `remind` touches no calendar server at all: it reads the mirrored state and
   * sends what is due. Its own mode because it runs on a much tighter cadence
   * than a sync does -- a reminder that is five minutes late is a reminder that
   * failed.
   */
  mode: z.enum(['discover', 'pull', 'remind']).default('pull'),
  /**
   * Ignores the stored sync token and re-reads everything. The recovery path
   * after the server forgets a token, and the manual escape hatch when a mirror
   * has drifted.
   */
  full: z.boolean().default(false),
});
export type CalendarSyncJob = z.infer<typeof calendarSyncJobSchema>;

/**
 * Turning one finished working session into one memory note.
 *
 * Carries the whole transcript because the distillation happens here and
 * nowhere else: the API refuses to store raw conversation, and a job payload
 * in Redis is the only place it rests, for as long as the job runs. Carries
 * the acting user for the same reason `documentCoverJobSchema` does -- the
 * page is written back through the REST API with a service token minted for
 * that human, so an automatically written memory passes exactly the permission
 * checks a hand-typed page does (ADR-014).
 */
export const memoryCaptureJobSchema = jobBase.extend({
  workspaceId: idSchema,
  userId: idSchema,
  /** Readable project label, already derived from the caller's path. */
  project: z.string().min(1).max(300),
  /** Stable key for the project page, so two spellings of one path share a page. */
  projectKey: z.string().min(1).max(300),
  client: z.string().min(1).max(40),
  sessionId: z.string().max(200).nullable().default(null),
  transcript: z.string().min(1),
  hint: z.string().max(500).nullable().default(null),
  /** When the session ended, so a replayed transcript is dated by the session. */
  endedAt: z.string().nullable().default(null),
});
export type MemoryCaptureJob = z.infer<typeof memoryCaptureJobSchema>;

/**
 * A nightly consolidation run (issue #46).
 *
 * Carries no content at all, unlike capture: the notes it works on are already
 * pages, and reading them is the job's own first step. One job is one project,
 * fanned out by the `consolidate-memories` maintenance sweep, which is also
 * where `projectDocumentId` is resolved: matching a project page by title in
 * two places is how two places end up disagreeing about which page it is.
 *
 * `userId` is the account the writes are made as, exactly as in capture: the
 * facts are ordinary pages and must pass the checks a hand-typed page passes.
 */
export const memoryConsolidateJobSchema = jobBase.extend({
  workspaceId: idSchema,
  userId: idSchema,
  /** Stable key of the project, as `remember` files its notes under. */
  projectKey: z.string().min(1).max(300),
  /** The project's page in the memory workspace. Its children are the notes. */
  projectDocumentId: idSchema,
});
export type MemoryConsolidateJob = z.infer<typeof memoryConsolidateJobSchema>;

/**
 * Looks for one entity's names in pages that already exist (issue #47).
 *
 * The materialization pass only ever sees the page being saved, so an entity
 * created today would be invisible on every page written before it, which is
 * most of them. This is the other direction: one name, every page.
 *
 * Enqueued when an entity is created and when its aliases change, never on a
 * schedule. A rescan is a full-text scan of the deployment; it is cheap enough
 * to run on a deliberate act and far too expensive to run nightly for nothing.
 */
export const entityRescanJobSchema = jobBase.extend({
  entityDocumentId: idSchema,
  /** The user whose readable workspaces bound the scan. */
  userId: idSchema,
  /** Why it ran, for the log. */
  reason: z.enum(['created', 'aliases_changed', 'candidate_confirmed']),
});
export type EntityRescanJob = z.infer<typeof entityRescanJobSchema>;

/**
 * One firing of one automation rule (issue #50, ADR-024).
 *
 * Carries the rule and the page rather than the event: by the time the job
 * runs, the debounce window has swallowed every event after the first, and
 * re-reading the page is the only way to act on what it says *now* instead of
 * on what it said when the first keystroke landed.
 *
 * `runId` is optional, and which producer sets it is the whole design of the run
 * log. A manual firing creates the row first, because a caller is waiting for a
 * handle to it. The event-driven path does not, because a debounce window
 * collapses many events into one job: creating a row per event would fill the
 * log with entries that never get a result, so the worker creates exactly one
 * when it starts, and one job is one run.
 */
export const automationJobSchema = jobBase.extend({
  ruleId: idSchema,
  runId: idSchema.nullable().default(null),
  workspaceId: idSchema,
  documentId: idSchema,
  trigger: automationTriggerSchema,
  /** What started it: a change, the clock, or somebody pressing the button. */
  origin: automationRunOriginSchema.default('EVENT'),
  /** How many automations deep the change that caused this was. */
  depth: z.number().int().min(0).max(10).default(0),
});
export type AutomationJob = z.infer<typeof automationJobSchema>;

/**
 * One build of one document into one file (issue #44, ADR-026).
 *
 * Carries only the job id: everything the build needs -- template, source,
 * resolved variables -- was written onto the `RenderJob` row when the API
 * accepted the request, and the row is what the status route reads. A payload
 * that repeated any of it would be a second copy able to disagree with the one
 * a human is looking at.
 */
export const renderJobPayloadSchema = jobBase.extend({
  jobId: idSchema,
  workspaceId: idSchema,
  userId: idSchema,
});
export type RenderJobPayload = z.infer<typeof renderJobPayloadSchema>;

/**
 * One build of one project (issue #43, ADR-027).
 *
 * Carries only the build id, for the same reason the render payload does:
 * everything the build needs was written onto the `ProjectBuild` row when the
 * API accepted the request, and that row is what the status route reads. A
 * payload repeating any of it could disagree with what a person is looking at.
 */
export const projectBuildJobSchema = jobBase.extend({
  buildId: idSchema,
  workspaceId: idSchema,
  userId: idSchema,
});
export type ProjectBuildJob = z.infer<typeof projectBuildJobSchema>;

/**
 * One notification for one person, fanned out to their devices (issue #30,
 * ADR-048).
 *
 * The job names the recipient and not their subscriptions, which is what makes
 * it idempotent in the way that matters: a device registered, retired or
 * switched to a different set of kinds between the enqueue and the send is
 * read as it is *now*. Enqueueing per subscription would deliver to a device
 * somebody just turned off.
 */
export const pushDeliveryJobSchema = jobBase.extend({
  userId: idSchema,
  kind: pushNotificationKindSchema,
  /**
   * A message to oneself (`POST /api/me/notify`, issue #211): the worker
   * writes each device's outcome on that message's targets, so its sender can
   * ask `GET /api/me/notify/:id` whether it arrived.
   */
  selfNoticeId: idSchema.optional(),
  notification: z.object({
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(500),
    url: z.string().max(2000).nullable(),
    tag: z.string().max(120).nullable(),
  }),
});
export type PushDeliveryJob = z.infer<typeof pushDeliveryJobSchema>;

/**
 * One notification mail, rendered and relayed by the worker (issue #102).
 *
 * The recipient is an address and not a user id, deliberately. A mail job is
 * queued by whoever already resolved the person -- and resolving them is where
 * "does this account still exist, is it disabled, did it ask for this" gets
 * decided. Re-resolving here would put that decision in two places and let the
 * two disagree.
 *
 * What travels is a template name and its values (see `mailMessageSchema`),
 * never a subject and a body: a queue that accepts prose accepts prose from
 * whoever can reach it.
 *
 * Deduplication is the producer's `jobId`, not a field here. A domain event
 * that may be dispatched twice enqueues under an id derived from the event, and
 * BullMQ ignores the second add -- for as long as the first job is still known
 * to Redis, which is `removeOnComplete` (an hour) rather than for ever. That is
 * the right window for the case this exists for: an outbox row redelivered
 * seconds later.
 *
 * `locale` is the recipient's language (issue #98, ADR-062), resolved by the
 * producer for the same reason the address is: it already read the account.
 * German by default, so a job queued before the field existed still parses
 * and still reads the way it would have.
 */
export const mailDeliveryJobSchema = jobBase.extend({
  recipient: mailRecipientSchema,
  mail: mailMessageSchema,
  locale: localeSchema.default(DEFAULT_LOCALE),
});
export type MailDeliveryJob = z.infer<typeof mailDeliveryJobSchema>;

/**
 * One step of a workflow run (issue #161, ADR-076).
 *
 * Three kinds, and none of them carries state: everything a step needs is on
 * the run and its node executions, so a job delivered twice, late, or after
 * a restart finds the rows as they are and does the right thing or nothing.
 *
 * - `advance` asks what may run next, records it, and finishes the run when
 *   nothing more can. Serialised per run by a row lock, so two at once are
 *   one after the other.
 * - `execute` runs one node attempt. The attempt is claimed with a lease
 *   before its handler is called; a second delivery finds it claimed.
 * - `resume` continues a waiting attempt once what it waits for happened
 *   (a timer, a work item, an attention item), claimed the same way.
 * - `start-event` starts a run from a page change once its debounce window
 *   has passed, re-checking that the workflow may still start by itself.
 */
export const workflowJobSchema = z.discriminatedUnion('kind', [
  jobBase.extend({ kind: z.literal('advance'), runId: idSchema }),
  jobBase.extend({ kind: z.literal('execute'), runId: idSchema, executionId: idSchema }),
  jobBase.extend({
    kind: z.literal('resume'),
    runId: idSchema,
    executionId: idSchema,
    wake: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('timer') }),
      z.object({
        kind: z.literal('work_item'),
        workItemId: idSchema,
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
      z.object({
        kind: z.literal('attention_item'),
        attentionItemId: idSchema,
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
    ]),
  }),
  jobBase.extend({
    kind: z.literal('start-event'),
    workflowId: idSchema,
    workspaceId: idSchema,
    nodeId: z.string().min(1).max(64),
    documentId: idSchema,
    trigger: automationTriggerSchema,
    /** How many automations or workflows deep the change was, plus one. */
    depth: z.number().int().min(0).max(10),
  }),
]);
export type WorkflowJob = z.infer<typeof workflowJobSchema>;

/**
 * A person asked for a conversation's history to be summarised now (issue
 * #287), with `/compact` or `exo_chat_compact`.
 *
 * Its own queue rather than a run on `ai`: nothing is answered, no tool is
 * offered and no budget of a run applies, and a run row would put a turn into
 * the transcript that nobody asked a question for. The API resolves the model
 * exactly as it would for the next message and hands it over, so the worker
 * summarises with what that message would have been answered by, and pays
 * with the same key (ADR-090, ADR-091).
 */
export const conversationCompactionJobSchema = jobBase.extend({
  conversationId: idSchema,
  workspaceId: idSchema,
  userId: idSchema,
  /** The slug the next message would run on; the compaction model setting still wins. */
  model: z.string().min(1).max(200),
  /** That model's `provider` column: a subscription preset or OpenRouter (issue #187). */
  provider: z.string().min(1).max(64),
});
export type ConversationCompactionJob = z.infer<typeof conversationCompactionJobSchema>;

/**
 * A person asked for a title for one of their conversations (issue #233).
 *
 * The one queue a request waits on: the API holds the HTTP request open until
 * the worker answers (`QueueRegistry.enqueueAndWait`), because the answer is a
 * few words the rename dialog shows at once. It runs in the worker for the
 * same reason a compaction does: only the worker reads a workspace's own key
 * (ADR-090, ADR-091). The job returns an `AiConversationTitleSuggestion` and
 * writes nothing; storing the title is the person's rename.
 */
export const conversationTitleJobSchema = jobBase.extend({
  conversationId: idSchema,
  workspaceId: idSchema,
  userId: idSchema,
  /** The slug the next message would run on; the compaction model setting still wins. */
  model: z.string().min(1).max(200),
  /** That model's `provider` column: a subscription preset or OpenRouter (issue #187). */
  provider: z.string().min(1).max(64),
});
export type ConversationTitleJob = z.infer<typeof conversationTitleJobSchema>;

/**
 * A person asked for page symbols that fit a page (issue #351).
 *
 * Waited on like a title suggestion (`QueueRegistry.enqueueAndWait`), and run
 * in the worker for the same reason: only the worker reads a workspace's own
 * key (ADR-090, ADR-091). The API read the page as the person and hands over
 * what the model may know, cut short: the title, the headings as topics and
 * the summary or opening. The worker reads no page. It writes one `ai_run`
 * of kind SUGGESTION for the usage report and returns a `PageIconSuggestion`;
 * setting a symbol is the person's click.
 */
export const pageIconSuggestionJobSchema = jobBase.extend({
  documentId: idSchema,
  /** The workspace that pays: the page's, or a share reader's own (issue #264). */
  workspaceId: idSchema,
  userId: idSchema,
  /** The workspace's default model; the compaction model setting still wins. */
  model: z.string().min(1).max(200),
  /** That model's `provider` column: a subscription preset or OpenRouter (issue #187). */
  provider: z.string().min(1).max(64),
  title: z.string().max(400),
  topics: z.array(z.string().max(200)).max(20),
  passage: z.string().max(1_000),
});
export type PageIconSuggestionJob = z.infer<typeof pageIconSuggestionJobSchema>;

/**
 * A person asked the search area for a short answer to their words (issue
 * #298). Waited on like a page symbol suggestion and run in the worker for the
 * same reason: only the worker reads a workspace's own key (ADR-090, ADR-091).
 * The API compiled the passages as the person (ADR-061) and hands them over
 * numbered; the worker reads no page, asks one model without tools, writes one
 * `ai_run` of kind SUGGESTION and returns a `SearchAnswer`.
 */
export const searchAnswerJobSchema = jobBase.extend({
  /** The workspace searched, which is also the one that pays. */
  workspaceId: idSchema,
  userId: idSchema,
  /** The workspace's default model; the compaction model setting still wins. */
  model: z.string().min(1).max(200),
  /** That model's `provider` column: a subscription preset or OpenRouter (issue #187). */
  provider: z.string().min(1).max(64),
  question: z.string().min(1).max(200),
  sources: z
    .array(
      z.object({
        number: z.number().int().min(1).max(SEARCH_ANSWER_MAX_SOURCES),
        documentId: idSchema,
        title: z.string().max(400),
        /** The page's chosen passages, verbatim, cut to the budget. */
        text: z.string().max(SEARCH_ANSWER_MAX_CHARS),
      }),
    )
    .min(1)
    .max(SEARCH_ANSWER_MAX_SOURCES),
});
export type SearchAnswerJob = z.infer<typeof searchAnswerJobSchema>;

/**
 * A picture asked for outside a page cover (issue #350, ADR-106).
 *
 * Waited on like a title suggestion (`QueueRegistry.enqueueAndWait`), and run
 * in the worker because only the worker reads a workspace's own key (ADR-090,
 * ADR-091). The API decided where the picture goes and who pays; the worker
 * draws it, hands it to the API as the person who asked (ADR-014), writes one
 * `ai_run` of kind IMAGE and returns an `ImageGenerationResult`.
 */
export const imageGenerationJobSchema = jobBase.extend({
  /** The workspace that pays: the conversation's, the page's, or a share reader's own (issue #264). */
  workspaceId: idSchema,
  userId: idSchema,
  prompt: z.string().min(1).max(2_000),
  /** A picture to change rather than draw from nothing, read as `userId` (issue #350). */
  sourceAttachmentId: idSchema.nullable().default(null),
  target: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('page'),
      documentId: idSchema,
      workspaceId: idSchema,
      /**
       * The run that asked, when an AI run did (issue #406, stage 3): a run
       * paid by the person's own connection never has its picture paid by a
       * shared key. Absent for a browser or an external agent.
       */
      runId: idSchema.optional(),
    }),
    z.object({
      kind: z.literal('conversation'),
      conversationId: idSchema,
      /** The chat run that asked; the picture is shown under its answer. */
      runId: idSchema,
      /** The page the conversation stands on, for the usage report. */
      documentId: idSchema.nullable(),
    }),
  ]),
});
export type ImageGenerationJob = z.infer<typeof imageGenerationJobSchema>;

/**
 * A voice message from the browser to turn into text (issue #211, ADR-136).
 *
 * Waited on like a picture (`QueueRegistry.enqueueAndWait`) and run in the
 * worker, because only the worker reads a person's or a workspace's own key.
 * The job carries the row's id and nothing else: the audio is an object the
 * row names, read once and deleted, and consent, availability and the payer
 * are asked again when the job runs. Answers a `TranscriptionResult`.
 */
export const transcriptionJobSchema = jobBase.extend({
  transcriptionId: idSchema,
});
export type TranscriptionJob = z.infer<typeof transcriptionJobSchema>;

/**
 * A database column filled by its AI instruction (issue #237, ADR-099).
 *
 * - `run` works through one batch the API created: an `ai_run` of kind FILL
 *   with its cells. The API decided what may be filled; the worker asks the
 *   model, one cell at a time, and hands every answer back to the API.
 * - `auto` is a row that was created or whose text changed, in a database
 *   with a column that fills itself. Debounced per row by the outbox
 *   dispatcher, and turned into a `run` through the API as the account that
 *   switched the column on, like an automation runs as its owner.
 */
export const databaseAiFillJobSchema = z.discriminatedUnion('kind', [
  jobBase.extend({ kind: z.literal('run'), runId: idSchema, workspaceId: idSchema }),
  jobBase.extend({
    kind: z.literal('auto'),
    workspaceId: idSchema,
    databaseId: idSchema,
    rowId: idSchema,
    trigger: aiAutoFillTriggerSchema,
  }),
]);
export type DatabaseAiFillJob = z.infer<typeof databaseAiFillJobSchema>;

/**
 * One pass over a Notion import (issue #390, ADR-115): `analyze` reads the
 * archive's directory into entries, `run` brings the chosen entries across.
 * Only the id travels; what to do is on the row.
 */
export const notionImportJobSchema = jobBase.extend({
  kind: z.enum(['analyze', 'run']),
  importId: idSchema,
});
export type NotionImportJob = z.infer<typeof notionImportJobSchema>;

/**
 * One search to judge in shadow mode, after it answered (issue #108,
 * ADR-127). Carries the query and what the caller was shown of each hit, for
 * the job's short life only: the record it leaves holds ids and numbers.
 * Enqueued debounced per person and workspace, so a search typed letter by
 * letter is judged once, as the words it settled on.
 */
export const decisionShadowJobSchema = jobBase.extend({
  kind: z.literal('search_rerank'),
  workspaceId: idSchema,
  query: z.string().min(1).max(200),
  candidates: z.array(searchShadowCandidateSchema).min(1).max(SEARCH_SHADOW_TOP_K),
});
export type DecisionShadowJob = z.infer<typeof decisionShadowJobSchema>;

/**
 * One export of a person's own data (issue #150, ADR-128). Names the row and
 * nothing else: who it is for and what it contains are read from the row and
 * the database when it runs, so a delayed job never packs an older picture.
 */
export const accountExportJobSchema = jobBase.extend({
  exportId: idSchema,
  userId: idSchema,
});
export type AccountExportJob = z.infer<typeof accountExportJobSchema>;

/**
 * One account deletion (issue #150, ADR-131). Names the row and nothing else:
 * the account, the steps already done and whether it is due are read from the
 * row when the job runs, so a job queued twice runs once.
 */
export const accountDeletionJobSchema = jobBase.extend({
  deletionId: idSchema,
});
export type AccountDeletionJob = z.infer<typeof accountDeletionJobSchema>;

/**
 * A message that arrived on a channel (issue #211, ADR-134). `update` names
 * the stored row and nothing else: who sent it and what it says are read from
 * the row, so a job queued twice processes once. `drain` posts the messages
 * that waited behind a run of the link's conversation, once that run is over.
 */
export const channelInboundJobSchema = z.discriminatedUnion('kind', [
  jobBase.extend({ kind: z.literal('update'), updateRowId: idSchema }),
  jobBase.extend({ kind: z.literal('drain'), bindingId: idSchema }),
  /**
   * One beat of the typing indicator while a run asked over the channel works
   * (ADR-135). Each beat queues the next; the link's `typingAt` lets only one
   * chain live, and the run's end or its age stops it.
   */
  jobBase.extend({ kind: z.literal('typing'), bindingId: idSchema, runId: idSchema }),
  /**
   * The notice a button was pressed under, drawn again from the item as it
   * is now (issue #441): what was chosen and, for an approved call, what
   * became of it. Queued by the press and again when the call ends; on this
   * queue, one job after another, so the last edit says the newest state.
   */
  jobBase.extend({
    kind: z.literal('approval_notice'),
    updateRowId: idSchema,
    attentionItemId: idSchema,
  }),
]);
export type ChannelInboundJob = z.infer<typeof channelInboundJobSchema>;

/**
 * One message to send on a channel (issue #211, ADR-134). Names the delivery
 * row only: the recipient's chat is read from the person's link when it is
 * sent, so an unlinked chat is never written to, and a run's answer is read
 * from the run, so no workspace text waits in Redis.
 */
export const channelDeliveryJobSchema = jobBase.extend({
  deliveryId: idSchema,
});
export type ChannelDeliveryJob = z.infer<typeof channelDeliveryJobSchema>;

/**
 * An approved call to run (issue #427, ADR-141). The answer settled its
 * attention item and marked the call `pending` in one statement; the worker
 * claims it from there, asks every check again but the foreign-text lock,
 * runs exactly the frozen call and records what happened. The browser's
 * answer waits for it (`QueueRegistry.enqueueAndWait`); a Telegram press
 * does not (issue #441) and names the pressed update instead, so the notice
 * is drawn again once the call ends. Answers a `CallApprovalRunResult`.
 */
export const approvedCallJobSchema = jobBase.extend({
  attentionItemId: idSchema,
  channelUpdateRowId: idSchema.optional(),
});
export type ApprovedCallJob = z.infer<typeof approvedCallJobSchema>;

export const JOB_SCHEMAS = {
  [QUEUE_NAMES.documentMaterialization]: materializeDocumentJobSchema,
  [QUEUE_NAMES.searchIndexing]: indexDocumentJobSchema,
  [QUEUE_NAMES.ai]: aiRunJobSchema,
  [QUEUE_NAMES.maintenance]: maintenanceJobSchema,
  [QUEUE_NAMES.attachmentText]: attachmentTextJobSchema,
  [QUEUE_NAMES.documentCover]: documentCoverJobSchema,
  [QUEUE_NAMES.documentOverview]: documentOverviewJobSchema,
  [QUEUE_NAMES.calendarSync]: calendarSyncJobSchema,
  [QUEUE_NAMES.memoryCapture]: memoryCaptureJobSchema,
  [QUEUE_NAMES.memoryConsolidate]: memoryConsolidateJobSchema,
  [QUEUE_NAMES.entityRescan]: entityRescanJobSchema,
  [QUEUE_NAMES.automation]: automationJobSchema,
  [QUEUE_NAMES.render]: renderJobPayloadSchema,
  [QUEUE_NAMES.projectBuild]: projectBuildJobSchema,
  [QUEUE_NAMES.push]: pushDeliveryJobSchema,
  [QUEUE_NAMES.mail]: mailDeliveryJobSchema,
  [QUEUE_NAMES.workflow]: workflowJobSchema,
  [QUEUE_NAMES.conversationCompaction]: conversationCompactionJobSchema,
  [QUEUE_NAMES.conversationTitle]: conversationTitleJobSchema,
  [QUEUE_NAMES.pageIconSuggestion]: pageIconSuggestionJobSchema,
  [QUEUE_NAMES.searchAnswer]: searchAnswerJobSchema,
  [QUEUE_NAMES.imageGeneration]: imageGenerationJobSchema,
  [QUEUE_NAMES.databaseAiFill]: databaseAiFillJobSchema,
  [QUEUE_NAMES.notionImport]: notionImportJobSchema,
  [QUEUE_NAMES.decisionShadow]: decisionShadowJobSchema,
  [QUEUE_NAMES.accountExport]: accountExportJobSchema,
  [QUEUE_NAMES.accountDeletion]: accountDeletionJobSchema,
  [QUEUE_NAMES.channelInbound]: channelInboundJobSchema,
  [QUEUE_NAMES.channelDelivery]: channelDeliveryJobSchema,
  [QUEUE_NAMES.transcription]: transcriptionJobSchema,
  [QUEUE_NAMES.approvedCall]: approvedCallJobSchema,
  [QUEUE_NAMES.embeddingBackfill]: maintenanceJobSchema,
} as const;

export type JobPayloadMap = {
  [QUEUE_NAMES.documentMaterialization]: MaterializeDocumentJob;
  [QUEUE_NAMES.searchIndexing]: IndexDocumentJob;
  [QUEUE_NAMES.ai]: AiRunJob;
  [QUEUE_NAMES.maintenance]: MaintenanceJob;
  [QUEUE_NAMES.attachmentText]: AttachmentTextJob;
  [QUEUE_NAMES.documentCover]: DocumentCoverJob;
  [QUEUE_NAMES.documentOverview]: DocumentOverviewJob;
  [QUEUE_NAMES.calendarSync]: CalendarSyncJob;
  [QUEUE_NAMES.memoryCapture]: MemoryCaptureJob;
  [QUEUE_NAMES.memoryConsolidate]: MemoryConsolidateJob;
  [QUEUE_NAMES.entityRescan]: EntityRescanJob;
  [QUEUE_NAMES.automation]: AutomationJob;
  [QUEUE_NAMES.render]: RenderJobPayload;
  [QUEUE_NAMES.projectBuild]: ProjectBuildJob;
  [QUEUE_NAMES.push]: PushDeliveryJob;
  [QUEUE_NAMES.mail]: MailDeliveryJob;
  [QUEUE_NAMES.workflow]: WorkflowJob;
  [QUEUE_NAMES.conversationCompaction]: ConversationCompactionJob;
  [QUEUE_NAMES.conversationTitle]: ConversationTitleJob;
  [QUEUE_NAMES.pageIconSuggestion]: PageIconSuggestionJob;
  [QUEUE_NAMES.searchAnswer]: SearchAnswerJob;
  [QUEUE_NAMES.imageGeneration]: ImageGenerationJob;
  [QUEUE_NAMES.databaseAiFill]: DatabaseAiFillJob;
  [QUEUE_NAMES.notionImport]: NotionImportJob;
  [QUEUE_NAMES.decisionShadow]: DecisionShadowJob;
  [QUEUE_NAMES.accountExport]: AccountExportJob;
  [QUEUE_NAMES.accountDeletion]: AccountDeletionJob;
  [QUEUE_NAMES.channelInbound]: ChannelInboundJob;
  [QUEUE_NAMES.channelDelivery]: ChannelDeliveryJob;
  [QUEUE_NAMES.transcription]: TranscriptionJob;
  [QUEUE_NAMES.approvedCall]: ApprovedCallJob;
  [QUEUE_NAMES.embeddingBackfill]: MaintenanceJob;
};
