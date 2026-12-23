import { type Job, type JobsOptions, Queue, QueueEvents } from 'bullmq';

import {
  EMBEDDING_BACKFILL_TASK,
  JOB_SCHEMAS,
  type JobPayloadMap,
  type MaintenanceJob,
  QUEUE_NAMES,
  type QueueName,
} from '@exocortex/contracts';
import { currentTraceCarrier, type Logger, withSpan } from '@exocortex/logger';

import { createRedisConnection, type Redis } from './connection';

/** The housekeeping jobs, by name; see `scheduleMaintenance`. */
type MaintenanceTaskName = MaintenanceJob['task'];

/** A cadence in milliseconds, for the sweeps that run far more often than daily. */
interface RepeatEvery {
  every: number;
}

/** A cron expression, for the ones that belong at a time of day. */
interface RepeatPattern {
  pattern: string;
}

/** Default retry policy. Every queue retries with exponential backoff. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  // Failed jobs are kept so they can be inspected; see docs/background-jobs.md.
  removeOnFail: { age: 7 * 24 * 3_600, count: 5_000 },
};

/**
 * Per-queue overrides layered on top of `DEFAULT_JOB_OPTIONS`.
 *
 * The `ai` queue gets its own retry policy: `createAiRunProcessor`
 * (`apps/worker/src/processors/ai-run.ts`) never throws on a provider or
 * timeout failure, it writes `FAILED`/`TIMED_OUT` itself, so BullMQ's retries
 * would only ever fire for an infrastructure error -- and a blind second
 * attempt there would pay for the prompt twice and can duplicate writes made
 * through `exo_page_write`, which is not idempotent (ADR-017).
 */
export const QUEUE_JOB_OPTIONS: Partial<Record<QueueName, JobsOptions>> = {
  [QUEUE_NAMES.ai]: {
    attempts: 1,
  },
  // A build is deterministic: a template that does not compile does not
  // compile the second time either, and the processor writes a terminal status
  // with the log itself rather than throwing (issue #44, ADR-026). A retry
  // would only start a second container for a PDF nobody is waiting for any
  // more -- asking again is the human's decision, and there is a button for it.
  [QUEUE_NAMES.render]: {
    attempts: 1,
  },
  // The next run is two minutes away and finds what this one left (issue #156).
  [QUEUE_NAMES.embeddingBackfill]: {
    attempts: 1,
  },
  // A project build, for exactly the same reason (issue #43, ADR-027): LaTeX
  // that does not compile does not compile the second time either.
  [QUEUE_NAMES.projectBuild]: {
    attempts: 1,
  },
  // A composition is a paid call whose failures the processor records itself
  // (issue #53, ADR-028), and whose input is unchanged on a retry: the second
  // attempt would buy the same paragraph twice. The next change to the page
  // enqueues another run anyway, and the hourly sweep is underneath that.
  [QUEUE_NAMES.documentOverview]: {
    attempts: 1,
  },
  // A requested compaction (issue #287) is one paid summariser call whose
  // outcome the processor writes onto the conversation itself; a second
  // attempt would buy the same summary twice. Asking again is the person's.
  [QUEUE_NAMES.conversationCompaction]: {
    attempts: 1,
  },
  // A title suggestion (issue #233) is waited on by an open request: a retry
  // after a backoff would answer nobody, and would pay for the call twice.
  // Kept briefly, because the request reads the answer the moment it is in.
  [QUEUE_NAMES.conversationTitle]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // Page symbols (issue #351) are waited on like a title: no retry, kept briefly.
  [QUEUE_NAMES.pageIconSuggestion]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // A search's short answer (issue #298) is waited on like a title: no retry, kept briefly.
  [QUEUE_NAMES.searchAnswer]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // A search judged in shadow mode (issue #108) is a measurement nobody waits
  // for: a retry would pay twice for it, and its record says when it failed.
  // Kept briefly, because the payload carries the query and the excerpts.
  [QUEUE_NAMES.decisionShadow]: {
    attempts: 1,
    removeOnComplete: { age: 60, count: 100 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // An approved call (issue #427) runs once or not at all: its row is claimed
  // before anything goes out, and a second attempt would find it taken.
  [QUEUE_NAMES.approvedCall]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // A picture (issue #350) is waited on like a title and is a paid call:
  // no retry, kept briefly.
  [QUEUE_NAMES.imageGeneration]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // An AI fill settles its own cells (issue #237): a second attempt would ask
  // the model again for cells the first one paid for. Asking again is a retry
  // somebody starts, which is a new batch.
  [QUEUE_NAMES.databaseAiFill]: {
    attempts: 1,
  },
  // A Notion import writes its own outcome onto its row and its entries
  // (issue #390, ADR-115) and never throws for a page that fails. A run that
  // dies with the worker is picked up again as a stalled job and goes on
  // where it stopped, because every entry records what it finished; asking
  // again after a failure is the person's retry.
  [QUEUE_NAMES.notionImport]: {
    attempts: 1,
  },
  // A personal data export (issue #150, ADR-128) writes its own outcome onto
  // its row and never throws for something a second attempt would repeat;
  // asking again is the person's. Kept briefly, because the row is the record.
  [QUEUE_NAMES.accountExport]: {
    attempts: 1,
    removeOnComplete: { age: 3_600, count: 100 },
    removeOnFail: { age: 86_400, count: 100 },
  },
  // An account deletion (issue #150, ADR-131) records its progress and its
  // failure on its row, and `run-account-deletions` queues it again; BullMQ's
  // own retry would run a second copy beside the sweep's. The payload is an
  // id, so nothing personal waits in Redis either way.
  [QUEUE_NAMES.accountDeletion]: {
    attempts: 1,
    removeOnComplete: { age: 3_600, count: 100 },
    removeOnFail: { age: 86_400, count: 100 },
  },
  // A channel message (issue #211, ADR-134) records its outcome on its row;
  // one stopped halfway is settled by `sweep-channels`, which can tell from
  // the conversation whether the message was already posted. A blind retry
  // could post it twice and start a second run.
  [QUEUE_NAMES.channelInbound]: {
    attempts: 1,
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400, count: 1_000 },
  },
  // A delivery counts its own attempts on its row and queues the next one
  // itself, delayed by Telegram's `retry_after` or a backoff, so BullMQ's
  // retry would only add a second clock beside the row's.
  [QUEUE_NAMES.channelDelivery]: {
    attempts: 1,
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400, count: 1_000 },
  },
  // A voice message (issue #211, ADR-136) is waited on like a picture and is
  // a paid call whose audio is deleted after the one try: no retry, and the
  // payload is an id, so keeping it briefly keeps nothing personal.
  [QUEUE_NAMES.transcription]: {
    attempts: 1,
    removeOnComplete: { age: 300, count: 200 },
    removeOnFail: { age: 3_600, count: 200 },
  },
  // A notification ages out of usefulness faster than anything else in this
  // list (issue #30, ADR-048): three quick attempts are worth it because a
  // push service does have bad minutes, but the fourth would arrive long
  // after the appointment it was about. The processor deletes a subscription
  // the service says is gone, so a retry never reaches a dead device.
  [QUEUE_NAMES.push]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
  },
  // A mail is the opposite case to the push above (issue #102): it does not
  // age out, and the thing it is usually waiting for -- a relay that is busy,
  // rate limiting us, or briefly down -- is measured in minutes rather than
  // seconds. So the base delay is thirty seconds, which spreads five attempts
  // over roughly eight minutes instead of fifteen. Retrying faster than the
  // relay recovers is how a deployment gets itself throttled.
  //
  // What is *not* retried at all is a refusal: `createMailDeliveryProcessor`
  // turns a 5xx and a rejected recipient into an unrecoverable failure, so
  // these attempts only ever buy another try at a fault that could pass.
  // A workflow step is idempotent by construction (issue #161): an advance
  // reads the rows and writes only what is missing, an execute claims its
  // attempt before calling the handler and finds it claimed the second time.
  // So BullMQ may retry an infrastructure error, quickly; a node's own
  // failure is never a thrown error here, it is a row the runtime retries
  // itself, bounded and visible.
  [QUEUE_NAMES.workflow]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
  },
  [QUEUE_NAMES.mail]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
  },
};

/** `enqueueAndWait` gave up: the job did not finish within the time it was given. */
export class QueueWaitTimeoutError extends Error {
  constructor(
    readonly queue: QueueName,
    readonly timeoutMs: number,
  ) {
    super(`No answer from the ${queue} queue within ${String(timeoutMs)} ms`);
    this.name = 'QueueWaitTimeoutError';
  }
}

/** Debounce window for document materialization. */
export const MATERIALIZATION_DEBOUNCE_MS = 2_000;
/** Upper bound so a continuously edited document is still materialized. */
export const MATERIALIZATION_MAX_DELAY_MS = 15_000;

/**
 * Redis key namespace for every queue. BullMQ's own default, kept as the
 * deployment's value so an upgrade never orphans the jobs already in Redis.
 */
export const DEFAULT_QUEUE_PREFIX = 'bull';

/**
 * Namespace for a test suite's queues.
 *
 * Redis is shared with the running deployment on this machine, and a queue name
 * alone is not a boundary: an enqueued job is picked up by whichever worker
 * polls that name, so a test's job went to the live `exocortex-worker` and a
 * test's `obliterate` erased the live queue. The prefix is that boundary. Give
 * each suite its own `label` so two suites running in parallel cannot consume
 * each other's jobs either.
 */
export function testQueuePrefix(label: string): string {
  return `${TEST_QUEUE_PREFIX_MARKER}${label}`;
}

/** Marks a prefix as belonging to a test suite; see `obliterateAll`. */
export const TEST_QUEUE_PREFIX_MARKER = 'exocortex-test-';

export interface QueueRegistryOptions {
  redisUrl: string;
  logger: Logger;
  /** Redis key namespace. Defaults to `DEFAULT_QUEUE_PREFIX`. */
  prefix?: string;
}

export interface EnqueueOptions extends JobsOptions {
  /**
   * Stable job id. Adding a job with an existing id is ignored by BullMQ, which
   * is what makes the producers idempotent.
   */
  jobId?: string;
}

/**
 * Typed access to all Exocortex queues.
 *
 * Payloads are validated with the shared zod schemas before they are written to
 * Redis, so a malformed job can never reach a worker.
 */
export class QueueRegistry {
  private readonly connection: Redis;
  private readonly queues = new Map<QueueName, Queue>();
  private readonly events = new Map<QueueName, QueueEvents>();
  private readonly logger: Logger;
  private readonly prefix: string;

  constructor(options: QueueRegistryOptions) {
    this.connection = createRedisConnection(options.redisUrl);
    this.prefix = options.prefix ?? DEFAULT_QUEUE_PREFIX;
    this.logger = options.logger.child({ component: 'queue-registry' });
  }

  /**
   * Untyped queue handle. BullMQ's own generics do not survive a mapped payload
   * type, so the type safety is provided by the zod validation in `enqueue`
   * instead of by the queue instance.
   */
  private rawQueue(name: QueueName): Queue {
    const existing = this.queues.get(name);
    if (existing !== undefined) return existing;
    const queue = new Queue(name, {
      connection: this.connection,
      prefix: this.prefix,
      defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, ...QUEUE_JOB_OPTIONS[name] },
    });
    this.queues.set(name, queue);
    return queue;
  }

  getQueue<TName extends QueueName>(name: TName): Queue<JobPayloadMap[TName]> {
    return this.rawQueue(name) as unknown as Queue<JobPayloadMap[TName]>;
  }

  /** Queue event stream, used by the API to forward job progress to clients. */
  getQueueEvents(name: QueueName): QueueEvents {
    const existing = this.events.get(name);
    if (existing !== undefined) return existing;
    const queueEvents = new QueueEvents(name, {
      connection: this.connection.duplicate(),
      prefix: this.prefix,
    });
    this.events.set(name, queueEvents);
    return queueEvents;
  }

  /**
   * Stamps the caller's trace context onto a payload that does not name one.
   *
   * This is what keeps a trace going across the queue (issue #57): the worker
   * reads `traceparent` back out and starts the job's span underneath the span
   * that enqueued it. A payload that already carries one is left alone, so a
   * job re-enqueued on behalf of an earlier one keeps pointing at its origin.
   */
  private withTraceContext<TName extends QueueName>(
    payload: JobPayloadMap[TName],
  ): JobPayloadMap[TName] {
    if (payload.traceparent !== undefined) return payload;
    const carrier = currentTraceCarrier();
    if (carrier === undefined) return payload;
    return { ...payload, traceparent: carrier.traceparent };
  }

  /** Validates and enqueues a job. */
  async enqueue<TName extends QueueName>(
    name: TName,
    payload: JobPayloadMap[TName],
    options: EnqueueOptions = {},
  ): Promise<string> {
    return withSpan(
      `queue.enqueue ${name}`,
      async (span) => {
        const parsed = JOB_SCHEMAS[name].parse(
          this.withTraceContext(payload),
        ) as JobPayloadMap[TName];
        const job = await this.rawQueue(name).add(name, parsed, options);
        span.setAttributes({ 'messaging.message.id': job.id });
        this.logger.debug('Job enqueued', {
          queue: name,
          jobId: job.id,
          correlationId: parsed.correlationId,
        });
        return job.id ?? '';
      },
      {
        kind: 'producer',
        correlationId: payload.correlationId,
        attributes: {
          'messaging.system': 'bullmq',
          'messaging.destination.name': name,
          'messaging.operation.name': 'send',
        },
      },
    );
  }

  /**
   * Enqueues a job and waits for its return value, for a request that answers
   * with what the worker found (issue #233). The event stream is opened before
   * the job is added, so a job that finishes at once is still heard.
   *
   * Throws when the job fails or `timeoutMs` passes. On a timeout a job that
   * has not started yet is withdrawn, because nobody is waiting for its answer
   * any more; one that is already running is left to finish.
   */
  async enqueueAndWait<TName extends QueueName>(
    name: TName,
    payload: JobPayloadMap[TName],
    options: { timeoutMs: number },
  ): Promise<unknown> {
    const events = this.getQueueEvents(name);
    await events.waitUntilReady();
    const parsed = JOB_SCHEMAS[name].parse(this.withTraceContext(payload)) as JobPayloadMap[TName];
    const job = await this.rawQueue(name).add(name, parsed);
    try {
      return (await job.waitUntilFinished(events, options.timeoutMs)) as unknown;
    } catch (error) {
      const state = await job.getState().catch(() => 'unknown');
      if (state === 'failed') throw error;
      if (state === 'waiting' || state === 'delayed' || state === 'prioritized') {
        await job.remove().catch(() => undefined);
      }
      throw new QueueWaitTimeoutError(name, options.timeoutMs);
    }
  }

  /**
   * Enqueues a job with a debounce window.
   *
   * If a delayed job with the same id already exists its delay is extended, up
   * to `maxDelayMs` after the first enqueue. This turns a stream of keystroke
   * driven events into at most one job per window (see ADR-005).
   */
  async enqueueDebounced<TName extends QueueName>(
    name: TName,
    payload: JobPayloadMap[TName],
    options: { jobId: string; delayMs?: number; maxDelayMs?: number } & JobsOptions,
  ): Promise<string> {
    const { jobId, delayMs = MATERIALIZATION_DEBOUNCE_MS, maxDelayMs, ...rest } = options;
    // BullMQ forbids ":" in custom job ids; failing here is far easier to
    // diagnose than a rejected `queue.add` deep inside a persistence hook.
    if (jobId.includes(':')) {
      throw new Error(`Invalid job id "${jobId}": custom job ids must not contain ":"`);
    }
    const parsed = JOB_SCHEMAS[name].parse(this.withTraceContext(payload)) as JobPayloadMap[TName];
    const queue = this.rawQueue(name);

    const existing = await queue.getJob(jobId);
    const kept =
      existing === undefined
        ? null
        : await this.keepPendingJob(existing, {
            queue: name,
            jobId,
            data: parsed,
            delayMs,
            cap: maxDelayMs ?? MATERIALIZATION_MAX_DELAY_MS,
          });
    if (kept !== null) return kept;

    // A finished job still holding this id has to go before a new one can take
    // it. `Queue.add` with an id that already exists returns the existing job
    // and adds nothing -- silently, with no error and no second run -- so
    // without this the *first* save of a document materializes and every
    // further save inside `removeOnComplete.age` does not. See the note on
    // `releaseFinishedJob`.
    if (existing !== undefined) await this.releaseFinishedJob(existing, name, jobId);

    const job = await queue.add(name, parsed, { ...rest, jobId, delay: delayMs });
    return job.id ?? jobId;
  }

  /**
   * Reuses a job that is already queued under the same id.
   *
   * Returns its id when the pending job stands in for the new one -- either
   * because its delay was extended, or because `cap` was reached and it must be
   * allowed to run. Returns `null` when the caller has to enqueue a new job.
   *
   * Split out of `enqueueDebounced` so neither half has to carry the other's
   * nesting: the decision here is four independent conditions, not a ladder.
   */
  private async keepPendingJob(
    existing: Job,
    options: { queue: QueueName; jobId: string; data: unknown; delayMs: number; cap: number },
  ): Promise<string | null> {
    const state = await existing.getState();
    if (state !== 'delayed' && state !== 'waiting') return null;

    // Cap reached: let the pending job run and do not postpone it further.
    const elapsed = Date.now() - existing.timestamp;
    if (elapsed + options.delayMs > options.cap) return existing.id ?? options.jobId;

    try {
      await existing.updateData(options.data);
      if (state === 'delayed') await existing.changeDelay(options.delayMs);
      return existing.id ?? options.jobId;
    } catch (error) {
      // The job may have started between the state check and the update.
      this.logger.debug('Debounced job could not be postponed, adding a new one', {
        queue: options.queue,
        jobId: options.jobId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Frees a debounce id whose job has already run.
   *
   * BullMQ keeps a completed job under its custom id until `removeOnComplete`
   * ages it out, and an `add` under an id that is still taken is a no-op that
   * reports success: it hands back the finished job, with its old data and its
   * `completed` state, and nothing runs. For a fixed id like
   * `materialize-<documentId>` that means exactly one materialization per
   * document per retention window -- the first one -- while every caller sees a
   * job id come back and assumes the work is queued.
   *
   * Removing it is safe in both directions. A job that another process removed
   * first throws, and that throw means the id is free, which is what we wanted;
   * a job that has meanwhile been re-added as pending is not in a finished
   * state and is left alone by the guard above.
   */
  private async releaseFinishedJob(job: Job, queue: QueueName, jobId: string): Promise<void> {
    try {
      await job.remove();
    } catch (error) {
      this.logger.debug('Finished debounced job was already gone', {
        queue,
        jobId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Registers the recurring maintenance jobs. Idempotent.
   *
   * Every one of them has the same shape -- the scheduler is named after the
   * task it runs, and a scheduled sweep is never scoped to one workspace or one
   * page -- so `schedule` below carries that shape and this stays a list of
   * cadences and the reasons for them.
   */
  async scheduleMaintenance(correlationId: string): Promise<void> {
    const queue = this.rawQueue(QUEUE_NAMES.maintenance);
    const schedule = (task: MaintenanceTaskName, repeat: RepeatEvery | RepeatPattern) =>
      queue.upsertJobScheduler(task, repeat, {
        name: QUEUE_NAMES.maintenance,
        data: { correlationId, task, workspaceId: null, documentId: null },
      });

    await schedule('dispatch-outbox', { every: 5_000 });
    await schedule('prune-snapshots', { pattern: '0 4 * * *' });
    await schedule('collect-orphaned-covers', { pattern: '30 4 * * *' });
    // Every minute: the second-line defence for a run whose worker died
    // without a chance to close it out itself (issue #16). See
    // `apps/worker/src/processors/maintenance.ts`.
    await schedule('reap-stale-ai-runs', { every: 60_000 });
    // Once a day, after the snapshot prune: the net underneath the
    // event-driven reference resolution, for rows whose target page appeared
    // in the same import that wrote them and which no later event revisits.
    // A no-op once every reference that can resolve has.
    await schedule('repair-document-links', { pattern: '15 4 * * *' });
    // Every five minutes, a small batch: this is what pulls pages that existed
    // before the reference index into it (issue #19), slowly enough that a
    // running deployment does not notice. Once every content row is marked it
    // costs one indexed query per run and nothing else.
    await schedule('backfill-document-links', { every: 300_000 });
    // Every five minutes, same cadence as the link backfill: the processor
    // itself is a no-op unless `activity.editSessionSnapshotsEnabled` is on,
    // and even then only takes a snapshot for a page whose content is both
    // new since its last checkpoint and due for the next one
    // (`activity.editSessionSnapshotIntervalMinutes`, minimum 5) -- the
    // scheduler's own cadence only has to be at least that fine (issue #20).
    await schedule('snapshot-active-documents', { every: 300_000 });
    // Every two minutes, a small batch. A no-op while semantic search is off,
    // and the only thing that ever fills the vector index for pages that
    // existed before it was switched on (issue #34, AP4). Faster than the link
    // backfill because a deployment that just enabled the feature is waiting
    // for it, and each batch is bounded by a paid call it pays for once.
    // On a queue of its own (issue #156): this one dispatches the outbox. The
    // scheduler that lived here until then is still in Redis and goes.
    await queue.removeJobScheduler(EMBEDDING_BACKFILL_TASK);
    await this.rawQueue(QUEUE_NAMES.embeddingBackfill).upsertJobScheduler(
      EMBEDDING_BACKFILL_TASK,
      { every: 120_000 },
      {
        name: QUEUE_NAMES.embeddingBackfill,
        data: { correlationId, task: EMBEDDING_BACKFILL_TASK, workspaceId: null, documentId: null },
      },
    );
    // Every ten minutes, a batch of up to 200 pages, and nothing at all once
    // the projections have caught up: an extraction enqueues its own re-index,
    // so this only ever sees the attachments read before the projection
    // carried their text and the occasional re-index that was lost (issue
    // #101). Slower than the embedding backfill because it costs one query
    // rather than a paid call, and nobody is waiting on it.
    await schedule('backfill-attachment-search-text', { every: 600_000 });
    // Every ten minutes as well, and a no-op once every file with text has
    // been screened (ADR-096): what is left is a failed screening from more
    // than a day ago, asked again.
    await schedule('screen-attachments', { every: 600_000 });
    // Every minute, one indexed query while nothing waits (issue #384): the
    // PDFs whose text engine failed are tried again when their growing gap
    // is over, for up to 24 hours.
    await schedule('retry-waiting-attachments', { every: 60_000 });
    // Every two minutes, ten pictures at most (issue #463, ADR-155): one
    // indexed query per run where no workspace has it switched on.
    await schedule('describe-pictures', { every: 120_000 });
    // Every minute, two indexed queries while nothing happened (issue #385):
    // a model the subscription refuses or nobody serves is news at once.
    await schedule('notify-operations', { every: 60_000 });
    // Daily at 19:00 UTC, evening in Europe: the summary of what is not worth
    // waking anybody for, sent only when there was any (issue #385).
    await schedule('send-operations-digest', { pattern: '0 19 * * *' });
    // Daily, with the other prunes: operational events are kept 90 days.
    await schedule('prune-operations', { pattern: '50 4 * * *' });
    // Daily, with the other prunes: tool usage days are kept 400 days (issue #402).
    await schedule('prune-tool-usage', { pattern: '55 4 * * *' });
    // Daily, with the other prunes: decision records are kept 180 days (issue #108).
    await schedule('prune-decision-records', { pattern: '57 4 * * *' });
    // Hourly: an export's archive is deleted within the hour it expires
    // (issue #150), and an export whose worker vanished is closed.
    await schedule('prune-account-exports', { every: 3_600_000 });
    // Every ten minutes: a deletion whose grace period ended runs within ten
    // minutes of it, and one whose worker stopped resumes as soon (issue #150).
    await schedule('run-account-deletions', { every: 600_000 });
    // Daily, after the other prunes and before the payload prune (issue #150
    // stage 3): one indexed query per retention setting that is switched on,
    // and nothing at all while every `retention.*` setting is 0, the default.
    await schedule('apply-retention', { pattern: '10 5 * * *' });
    // Every two minutes (issue #211): a message from a messenger whose job was
    // lost is picked up again quickly, and the prune it also does is a few
    // indexed deletes once the tables are small.
    await schedule('sweep-channels', { every: 120_000 });
    // Every minute (issue #211, ADR-135): a question waiting for somebody
    // with a linked chat is news now, and a lost typing indicator comes
    // back within the minute. Two indexed queries while nothing waits.
    await schedule('notify-channel-attention', { every: 60_000 });
    // Every ten minutes while there are passages without a heading, and
    // nothing afterwards (issue #118). Same shape and same reason as the
    // sweep above: it enqueues ordinary re-indexing, which writes the anchor
    // without paying for a vector, so the only cost is one indexed query per
    // run once it has caught up.
    await schedule('backfill-passage-anchors', { every: 600_000 });
    // Every ten minutes while a projection has no block map, and nothing
    // afterwards (issue #280). The same shape again: ordinary re-indexing of
    // up to 200 pages, which pays no model call for unchanged text.
    await schedule('backfill-search-block-map', { every: 600_000 });
    // Every ten minutes while a long attachment has no passages (issue #387),
    // and one indexed query afterwards. Ten pages per run rather than 200:
    // each re-index reads every file of its page whole, up to five million
    // characters apiece, on a host other services share.
    await schedule('backfill-attachment-search-passages', { every: 600_000 });
    // Daily, after the snapshot sweep. Does nothing while
    // `memory.retentionDays` is zero, which is the default.
    await schedule('prune-memories', { pattern: '15 4 * * *' });
    // Daily, after the other sweeps. One indexed DELETE that matches nothing on
    // almost every run: invitations expire in a week and are kept for a month
    // after that, so this only ever has work in a deployment that invites people
    // and gets ignored (issue #3).
    await schedule('prune-invitations', { pattern: '45 4 * * *' });
    // Hourly, because client registration is open to anyone and a week of
    // registrations nobody used is all this table should ever hold beyond the
    // clients people connected (issue #421). One query that finds nothing on
    // almost every run; it reads the table without an index on `createdAt`,
    // which is cheap for as long as the sweep keeps the table small.
    await schedule('prune-oauth-clients', { pattern: '40 * * * *' });
    // Daily, beside the other prunes (issue #437): every refresh already
    // sweeps its own device, so this only finds the devices nobody uses any
    // more, a code nobody exchanged and the revoked devices of months ago.
    await schedule('prune-app-sign-ins', { pattern: '42 4 * * *' });
    // Daily, beside it. Tickets live ten minutes and are kept a day after
    // that, so a failed upload can still be read back the next morning; the
    // files they produced do not depend on them (ADR-064).
    await schedule('prune-upload-tickets', { pattern: '50 4 * * *' });
    // Hourly, not nightly. A message carries its own `expiresAt`, so unlike
    // every other sweep here this one is not waiting for a retention setting
    // somebody has to switch on -- it is the mechanism the mailbox's promise
    // rests on, and "expires in a day" should mean a day rather than a day plus
    // however long until 4am (issue #51).
    await schedule('prune-agent-messages', { pattern: '20 * * * *' });
    // Daily, with the other sweeps. Two indexed DELETEs that usually match
    // nothing: the journal is kept for ninety days by default, so this only has
    // work once a deployment has been letting agents write for a season
    // (issue #49).
    await schedule('prune-agent-journal', { pattern: '50 4 * * *' });
    // Daily, before the note prune: facts are distilled from notes, so the
    // distilling has to happen while the notes are still there. A no-op while
    // `memory.consolidationEnabled` is off, which is the default.
    await schedule('consolidate-memories', { pattern: '0 3 * * *' });
    // Daily, after the consolidation: a fact confirmed tonight should not lose
    // weight in the same hour it gained it.
    await schedule('decay-memory-facts', { pattern: '45 3 * * *' });
    // Daily, last of the nightly sweeps. A no-op while
    // `ai.runPayloadRetentionDays` is zero, which is the default; once it is
    // set, one indexed UPDATE that finds a handful of rows a day (issue #10).
    // Hourly. Who serves a model, and what a `latest` alias points at, both
    // move on their own, and every request's provider allowlist is planned
    // from that snapshot (ADR-032). Hourly rather than every few minutes:
    // prices and providers change on the scale of days, and a run that sees an
    // alias answer as something else marks the row for the next sweep itself.
    await schedule('sync-ai-model-routes', { pattern: '7 * * * *' });
    await schedule('prune-ai-run-payloads', { pattern: '30 5 * * *' });
    // Daily, after the journal prune. A no-op while
    // `automations.runRetentionDays` is zero; once it is set, one indexed
    // DELETE that finds nothing on a deployment quieter than its retention
    // window (issue #50).
    await schedule('prune-automation-runs', { pattern: '55 4 * * *' });
    // Every minute, which is also the finest a schedule can be (issue #73).
    // The clock's half of the automation trigger side: one indexed query over
    // `nextRunAt` that finds nothing on a deployment with no scheduled rules.
    await schedule('run-due-automations', { every: 60_000 });
    // Every minute, the workflow runtime's net (issue #161): due schedules,
    // expired leases, lost jobs, timers and deadlines. Each half is one
    // indexed query that finds nothing on a deployment without workflows.
    await schedule('sweep-workflow-runs', { every: 60_000 });
    // Every minute, and a no-op on almost all of them: nobody has comment
    // mail switched on by default, and the sweep's first query asks whether
    // anybody is owed anything (issue #106). The cadence is the finest a
    // schedule can be because `IMMEDIATE` means it: a mail that waits its
    // debounce and then another four minutes for a sweep is not immediate.
    await schedule('send-comment-digests', { every: 60_000 });
    // Every two minutes: this one is not a nightly sweep. Half of it closes
    // builds whose worker is gone, and a person watching a spinner should not
    // have to wait until tomorrow to be told that nothing is coming (issue #44).
    await schedule('reap-render-jobs', { every: 120_000 });
    // And the same cadence for project builds, for the same reason (issue #43).
    await schedule('reap-project-builds', { every: 120_000 });
    // Every minute, the same cadence as the AI run reaper it follows: a run
    // that failed behind a work item shows up in the attention inbox within
    // two minutes of failing, whichever of the paths closed it (issue #139).
    await schedule('raise-run-failure-attention', { every: 60_000 });
    // Same cadence: a run that ended unfinished leaves a working state within
    // two minutes, so a retry from the inbox already starts from it (#142).
    await schedule('checkpoint-interrupted-runs', { every: 60_000 });
    // Every ten minutes: an approval of a refused call lives a day (issue
    // #427), and one that ran out stays answerable for no longer than that.
    await schedule('expire-call-approvals', { every: 600_000 });
    // Hourly, off the hour so it never lands with the nightly sweeps. The
    // safety net under materialization: whoever writes the canonical state
    // enqueues the job that derives everything else, and a lost enqueue is
    // lost in silence. A run costs one indexed query while nothing is behind.
    await schedule('rematerialize-stale-content', { pattern: '25 * * * *' });
    // Hourly, twenty minutes after the materialization net so the two never
    // run together: the same kind of safety net one layer further out. An
    // overview is composed from digests that materialization produces, and a
    // sweep that ran first would compose from yesterday's text (issue #53).
    await schedule('refresh-stale-overviews', { pattern: '45 * * * *' });
    this.logger.info('Maintenance schedulers registered');
  }

  /**
   * Registers the calendar sync schedulers.
   *
   * Three cadences, because the three modes cost very different things. `pull`
   * reads changed objects and, thanks to sync tokens and etags, costs one REPORT
   * per calendar when nothing happened -- cheap enough for every five minutes.
   * `discover` re-lists the collections and may create documents and columns, so
   * it runs once a day: a new calendar appearing on someone's phone does not need
   * to show up here within the minute.
   *
   * `remind` runs every minute and talks to no calendar server at all. The tight
   * cadence is the point: a reminder is a promise about a time, and one that
   * arrives four minutes late has broken it. It costs one indexed query per tick
   * and nothing else while nothing is due.
   *
   * All three are no-ops without a `calendar_account` row, so registering them on
   * a deployment that has no calendar costs one indexed query per tick.
   */
  async scheduleCalendarSync(correlationId: string): Promise<void> {
    const queue = this.rawQueue(QUEUE_NAMES.calendarSync);
    await queue.upsertJobScheduler(
      'calendar-pull',
      { every: 300_000 },
      {
        name: QUEUE_NAMES.calendarSync,
        data: { correlationId, accountId: null, mode: 'pull', full: false },
      },
    );
    await queue.upsertJobScheduler(
      'calendar-discover',
      { pattern: '15 5 * * *' },
      {
        name: QUEUE_NAMES.calendarSync,
        data: { correlationId, accountId: null, mode: 'discover', full: false },
      },
    );
    await queue.upsertJobScheduler(
      'calendar-remind',
      { every: 60_000 },
      {
        name: QUEUE_NAMES.calendarSync,
        data: { correlationId, accountId: null, mode: 'remind', full: false },
      },
    );
    this.logger.info('Calendar sync schedulers registered');
  }

  /**
   * Deletes every key matching `pattern` on the registry's connection, by
   * `SCAN` rather than `KEYS` so a large keyspace is never blocked. For keys
   * outside BullMQ's namespace that name a person, which an account deletion
   * removes (issue #150, ADR-131). Answers how many were deleted.
   */
  async deleteKeysMatching(pattern: string): Promise<number> {
    let cursor = '0';
    let deleted = 0;
    do {
      const [next, keys] = await this.connection.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
      cursor = next;
      if (keys.length > 0) deleted += await this.connection.del(...keys);
    } while (cursor !== '0');
    return deleted;
  }

  async ping(): Promise<boolean> {
    const result = await this.connection.ping();
    return result === 'PONG';
  }

  /**
   * Deletes every queue in this registry's namespace, jobs included.
   *
   * For test teardown: a suite's jobs are never consumed, since no worker runs
   * on a test prefix, so without this they stay in Redis for good. It refuses to
   * run on any other prefix, because on the deployment's namespace it would
   * delete the work the live worker is about to do -- which is exactly what
   * happened while the suites shared it.
   */
  async obliterateAll(): Promise<void> {
    if (!this.prefix.startsWith(TEST_QUEUE_PREFIX_MARKER)) {
      throw new Error(
        `obliterateAll refused: prefix "${this.prefix}" is not a test namespace. ` +
          'Pass `prefix: testQueuePrefix("<suite>")` to the registry.',
      );
    }
    for (const name of Object.values(QUEUE_NAMES)) {
      await this.rawQueue(name)
        .obliterate({ force: true })
        .catch(() => {
          // A queue no test touched was never created; nothing to clean up.
        });
    }
  }

  /** Closes every queue and the shared connection. */
  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    await Promise.all([...this.events.values()].map((events) => events.close()));
    this.queues.clear();
    this.events.clear();
    await this.connection.quit();
    this.logger.info('Queue registry closed');
  }
}
