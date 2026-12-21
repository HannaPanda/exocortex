import { Inject, Injectable } from '@nestjs/common';

import {
  type CallApprovalRunResult,
  callApprovalRunResultSchema,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';

import { LOGGER } from '../common/logger.provider';
import { PRISMA, QUEUES } from '../platform/platform.module';

/**
 * How long an answer waits for its approved call (issue #427). Above the
 * longest a tool call of the loop may take (`ai.toolCallTimeoutMs` and the
 * external server's own limit), so a call that answers at all answers
 * before this gives up.
 */
export const CALL_APPROVAL_WAIT_MS = 120_000;

/**
 * The API's half of an approved call (issue #427, ADR-141).
 *
 * The API never runs a tool outside its own routes, and the client for an
 * external server lives in the worker (ADR-086), so the call is run there:
 * the answer marks it `pending` in the statement that settles the item, this
 * hands the item's id to the `approved-call` queue and waits for the outcome,
 * and the chat is carried on afterwards with it. A wait that runs out takes
 * the call back if the worker has not claimed it yet (`not_started`); one
 * already running is left to finish and records its own outcome.
 */
@Injectable()
export class CallApprovalsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Runs the approved call in the worker and answers what became of it. */
  async run(attentionItemId: string, correlationId: string): Promise<CallApprovalRunResult> {
    try {
      const raw = await this.queues.enqueueAndWait(
        QUEUE_NAMES.approvedCall,
        { correlationId, attentionItemId },
        { timeoutMs: CALL_APPROVAL_WAIT_MS },
      );
      return callApprovalRunResultSchema.parse(raw);
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) {
        this.logger.warn('An approved call failed in the worker', {
          attentionItemId,
          correlationId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      // Taken back unless the worker already holds it: then it never runs.
      const withdrawn = await this.prisma.$executeRaw`
        UPDATE "attention_item"
           SET "resolution" = "resolution" || '{"callOutcome":"not_started","callCode":"not_started"}'::jsonb
         WHERE "id" = ${attentionItemId}
           AND "resolution"->>'callOutcome' = 'pending'`;
      if (withdrawn === 1) return { outcome: 'not_started', code: 'not_started' };
      return { outcome: 'running', code: null };
    }
  }
}
