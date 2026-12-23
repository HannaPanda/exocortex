import { type AiSidePurpose } from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';
import { Tally, type TallyOptions, utcDay } from './tally';

/**
 * What model calls without a run of their own cost (issue #462, ADR-153):
 * embeddings, decisions, picture descriptions, summaries and background work.
 * One row per day, purpose, model and payer, numbers only: thousands of these
 * calls happen a day and none of them is worth a row, but their sum is money.
 */
export interface AiSideUsageEntry {
  purpose: AiSidePurpose;
  /** As it was asked for, so that one model is one line. */
  model: string;
  /** Paid by a workspace's or a person's connection rather than the deployment's. */
  ownKey: boolean;
  inputTokens: number;
  outputTokens: number;
  /** As the provider reported it; `null` when it named no price. */
  costMicroUsd: number | null;
  at?: Date;
}

export interface AiSideUsageRow {
  day: string;
  purpose: AiSidePurpose;
  model: string;
  ownKey: boolean;
  calls: number;
  /** Calls the provider named no price for. */
  unpricedCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Not whole: embedding a question costs a fraction of a micro-dollar. */
  costMicroUsd: number;
}

/** As long as the tool count (`prune-tool-usage`), so months can be compared. */
export const AI_SIDE_USAGE_RETENTION_DAYS = 400;

export async function writeAiSideUsageRows(
  prisma: PrismaClient,
  rows: readonly AiSideUsageRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const values = rows.map(
    (row) =>
      Prisma.sql`(${row.day}::date, ${row.purpose}, ${row.model}, ${row.ownKey}, ${row.calls}::int, ${row.unpricedCalls}::int, ${row.inputTokens}::bigint, ${row.outputTokens}::bigint, ${row.costMicroUsd}::double precision)`,
  );
  await prisma.$executeRaw`
    INSERT INTO "ai_side_usage_day" ("day", "purpose", "model", "ownKey", "calls", "unpricedCalls", "inputTokens", "outputTokens", "costMicroUsd")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("day", "purpose", "model", "ownKey") DO UPDATE SET
      "calls" = "ai_side_usage_day"."calls" + EXCLUDED."calls",
      "unpricedCalls" = "ai_side_usage_day"."unpricedCalls" + EXCLUDED."unpricedCalls",
      "inputTokens" = "ai_side_usage_day"."inputTokens" + EXCLUDED."inputTokens",
      "outputTokens" = "ai_side_usage_day"."outputTokens" + EXCLUDED."outputTokens",
      "costMicroUsd" = "ai_side_usage_day"."costMicroUsd" + EXCLUDED."costMicroUsd"`;
}

export class AiSideUsageTally extends Tally<AiSideUsageEntry, AiSideUsageRow> {
  constructor(prisma: PrismaClient, options: TallyOptions) {
    super(
      {
        keyOf: (entry, at) =>
          [utcDay(at), entry.purpose, entry.model, String(entry.ownKey)].join('\u0000'),
        rowOf: (entry, at) => ({
          day: utcDay(at),
          purpose: entry.purpose,
          model: entry.model,
          ownKey: entry.ownKey,
          calls: 1,
          unpricedCalls: entry.costMicroUsd === null ? 1 : 0,
          inputTokens: entry.inputTokens,
          outputTokens: entry.outputTokens,
          costMicroUsd: entry.costMicroUsd ?? 0,
        }),
        add: (row, entry) => {
          row.calls += 1;
          row.unpricedCalls += entry.costMicroUsd === null ? 1 : 0;
          row.inputTokens += entry.inputTokens;
          row.outputTokens += entry.outputTokens;
          row.costMicroUsd += entry.costMicroUsd ?? 0;
        },
        write: (rows) => writeAiSideUsageRows(prisma, rows),
      },
      options,
    );
  }
}

/**
 * Who a call is counted for: the purpose and whether its payer is not the
 * deployment. What comes back takes one answered call's figures.
 */
export type AiSideCharge = (
  purpose: AiSidePurpose,
  ownKey: boolean,
) => (
  figures: Pick<AiSideUsageEntry, 'model' | 'inputTokens' | 'outputTokens' | 'costMicroUsd'>,
) => void;

export function chargeTo(tally: AiSideUsageTally): AiSideCharge {
  return (purpose, ownKey) => (figures) => tally.record({ purpose, ownKey, ...figures });
}
