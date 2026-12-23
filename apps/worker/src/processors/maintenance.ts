import { EMBEDDING_BATCH_SIZE } from '@exocortex/ai';
import { type QUEUE_NAMES, type Settings } from '@exocortex/contracts';
import { type HybridSearchAdapter, type PrismaClient } from '@exocortex/database';
import { type JobContext, type QueueRegistry, type RedisEventBus } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { runAccountDeletions } from './maintenance-tasks/account-deletions';
import { pruneAccountExports } from './maintenance-tasks/account-exports';
import { syncAiModelRoutes } from './maintenance-tasks/ai-model-routes';
import { pruneAppSignIns } from './maintenance-tasks/app-sign-ins';
import { screenAttachments } from './maintenance-tasks/attachment-screening';
import { retryWaitingAttachments } from './maintenance-tasks/attachment-waiting';
import { raiseRunFailureAttention } from './maintenance-tasks/attention';
import { runDueAutomations } from './maintenance-tasks/automation-schedules';
import { expireCallApprovals } from './maintenance-tasks/call-approvals';
import { notifyChannelAttention } from './maintenance-tasks/channel-attention';
import { sweepChannels } from './maintenance-tasks/channels';
import {
  collectOrphanedCovers,
  pruneAgentJournal,
  pruneAgentMessages,
  pruneAiRunPayloads,
  pruneAutomationRuns,
  pruneInvitations,
  pruneMemories,
  pruneUploadTickets,
  reapProjectBuilds,
  reapRenderJobs,
  reapStaleAiRuns,
} from './maintenance-tasks/cleanup';
import { sendCommentDigests } from './maintenance-tasks/comment-digests';
import { rematerializeStaleContent } from './maintenance-tasks/content';
import { type MaintenanceTask } from './maintenance-tasks/context';
import { backfillLinks, repairLinks, resolveLinks } from './maintenance-tasks/links';
import { consolidateMemories, decayMemoryFacts } from './maintenance-tasks/memory-facts';
import { pruneOauthClients } from './maintenance-tasks/oauth-clients';
import {
  notifyOperations,
  pruneDecisionRecords,
  pruneOperations,
  pruneToolUsage,
  sendOperationsDigest,
} from './maintenance-tasks/operations';
import { dispatchOutbox } from './maintenance-tasks/outbox';
import { refreshStaleOverviews } from './maintenance-tasks/overview-sweep';
import { describePictures } from './maintenance-tasks/pictures';
import { applyRetention } from './maintenance-tasks/retention';
import {
  backfillAttachmentSearchPassages,
  backfillAttachmentSearchText,
  backfillEmbeddings,
  backfillPassageAnchors,
  backfillSearchBlockMap,
  vacuumSearchIndex,
} from './maintenance-tasks/search-index';
import { pruneSnapshots, snapshotActiveDocuments } from './maintenance-tasks/snapshots';
import { checkpointInterruptedRuns } from './maintenance-tasks/work-checkpoints';
import { sweepWorkflows } from './maintenance-tasks/workflows';

export {
  pruneSnapshotIds,
  SNAPSHOT_PRUNE_MAX_PER_RUN,
  snapshotsToThin,
} from './maintenance-tasks/snapshots';

export interface MaintenanceDependencies {
  prisma: PrismaClient;
  queues: QueueRegistry;
  storage: ObjectStorage;
  /**
   * The same adapter the indexing worker writes through, so `backfill-embeddings`
   * produces exactly what ordinary indexing produces -- including the "text has
   * not changed" check that keeps a re-run from paying for the same vector twice.
   */
  search: HybridSearchAdapter;
  /** Publishes `ai.run.failed` for a run `reap-stale-ai-runs` closes out. */
  bus: RedisEventBus;
  /**
   * Same resolver the AI processor uses. `prune-snapshots` and
   * `snapshot-active-documents` also read their tuning from here
   * (`activity.*`, ADR-013) rather than from a constructor option, so an
   * admin can change retention without a redeploy.
   */
  settings: (workspaceId?: string) => Promise<Settings>;
  /** Outbox rows dispatched per run. */
  outboxBatchSize?: number;
  /**
   * How long a cover-only upload is kept after it stops being a cover. The
   * grace period is what makes the sweep safe against a client that uploads
   * first and points the page at the file a moment later.
   */
  orphanedCoverGraceMs?: number;
  /** Content rows the reference backfill extracts per run. */
  linkBackfillBatchSize?: number;
  /** Documents per embedding request inside a backfill run. */
  embeddingBackfillBatchSize?: number;
  /** Whether the environment holds an OpenRouter key; absent means it does. */
  deploymentEmbeds?: boolean;
  /** Where the OpenRouter catalogue is read from (ADR-032). */
  openRouterBaseUrl: string;
  /** Public base URL, so a notification can link back to the page it is about. */
  appUrl: string;
}

type MaintenanceTaskName = JobContext<typeof QUEUE_NAMES.maintenance>['payload']['task'];

/**
 * Every housekeeping job, by name.
 *
 * A `Record` over the task union rather than a switch, so a task added to the
 * contract without a handler here is a type error rather than something the
 * old exhaustiveness guard had to catch at runtime.
 */
const TASKS: Record<MaintenanceTaskName, MaintenanceTask> = {
  'dispatch-outbox': dispatchOutbox,
  'prune-snapshots': pruneSnapshots,
  'snapshot-active-documents': snapshotActiveDocuments,
  'collect-orphaned-covers': collectOrphanedCovers,
  'vacuum-search-index': vacuumSearchIndex,
  'reap-stale-ai-runs': reapStaleAiRuns,
  'send-comment-digests': sendCommentDigests,
  'resolve-document-links': resolveLinks,
  'repair-document-links': repairLinks,
  'backfill-document-links': backfillLinks,
  'rematerialize-stale-content': rematerializeStaleContent,
  'refresh-stale-overviews': refreshStaleOverviews,
  'backfill-embeddings': backfillEmbeddings,
  'backfill-attachment-search-text': backfillAttachmentSearchText,
  'screen-attachments': screenAttachments,
  'retry-waiting-attachments': retryWaitingAttachments,
  'describe-pictures': describePictures,
  'notify-operations': notifyOperations,
  'send-operations-digest': sendOperationsDigest,
  'prune-operations': pruneOperations,
  'prune-tool-usage': pruneToolUsage,
  'prune-decision-records': pruneDecisionRecords,
  'prune-account-exports': pruneAccountExports,
  'run-account-deletions': runAccountDeletions,
  'apply-retention': applyRetention,
  'backfill-passage-anchors': backfillPassageAnchors,
  'backfill-search-block-map': backfillSearchBlockMap,
  'backfill-attachment-search-passages': backfillAttachmentSearchPassages,
  'prune-memories': pruneMemories,
  'prune-invitations': pruneInvitations,
  'prune-oauth-clients': pruneOauthClients,
  'prune-app-sign-ins': pruneAppSignIns,
  'prune-upload-tickets': pruneUploadTickets,
  'prune-agent-messages': pruneAgentMessages,
  'consolidate-memories': consolidateMemories,
  'decay-memory-facts': decayMemoryFacts,
  'prune-ai-run-payloads': pruneAiRunPayloads,
  'prune-agent-journal': pruneAgentJournal,
  'prune-automation-runs': pruneAutomationRuns,
  'run-due-automations': runDueAutomations,
  'sweep-workflow-runs': sweepWorkflows,
  'sync-ai-model-routes': syncAiModelRoutes,
  'reap-render-jobs': reapRenderJobs,
  'reap-project-builds': reapProjectBuilds,
  'raise-run-failure-attention': raiseRunFailureAttention,
  'checkpoint-interrupted-runs': checkpointInterruptedRuns,
  'expire-call-approvals': expireCallApprovals,
  'sweep-channels': sweepChannels,
  'notify-channel-attention': notifyChannelAttention,
};

/**
 * Maintenance processor.
 *
 * Thirty unrelated sweeps share one queue and one schedule; what they have
 * in common is that nobody is waiting for them. The work itself lives one per
 * function in `maintenance-tasks/`, grouped by what it touches. The one that
 * waits for a model runs on a queue of its own through this same function.
 */
export function createMaintenanceProcessor(dependencies: MaintenanceDependencies) {
  return async ({
    payload,
    logger,
    reportProgress,
  }: JobContext<
    typeof QUEUE_NAMES.maintenance | typeof QUEUE_NAMES.embeddingBackfill
  >): Promise<void> => {
    await TASKS[payload.task]({
      prisma: dependencies.prisma,
      queues: dependencies.queues,
      storage: dependencies.storage,
      search: dependencies.search,
      bus: dependencies.bus,
      settings: dependencies.settings,
      openRouterBaseUrl: dependencies.openRouterBaseUrl,
      appUrl: dependencies.appUrl,
      outboxBatchSize: dependencies.outboxBatchSize ?? 100,
      orphanedCoverGraceMs: dependencies.orphanedCoverGraceMs ?? 60 * 60 * 1000,
      linkBackfillBatchSize: dependencies.linkBackfillBatchSize ?? 50,
      deploymentEmbeds: dependencies.deploymentEmbeds ?? true,
      embeddingBackfillBatchSize: dependencies.embeddingBackfillBatchSize ?? EMBEDDING_BATCH_SIZE,
      payload,
      logger,
      reportProgress,
    });
  };
}
