import { AI_SIDE_PURPOSES, type AiSidePurpose, type AiUsageSideRow } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

function isSidePurpose(value: string): value is AiSidePurpose {
  return (AI_SIDE_PURPOSES as readonly string[]).includes(value);
}

function startOfDay(moment: Date): Date {
  return new Date(`${moment.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

/**
 * What ran beside the runs in a window (issue #462, ADR-153), the costliest
 * first. The counter keeps whole UTC days, so every day the window touches
 * counts in full.
 */
export async function readSideUsage(
  prisma: PrismaClient,
  from: Date,
  to: Date,
): Promise<AiUsageSideRow[]> {
  // `day` is a date, so a moment is compared as its day: with `lt: to` the day
  // `to` falls on, usually today, would be left out.
  const firstDay = startOfDay(from);
  const lastDay = startOfDay(new Date(to.getTime() - 1));
  const groups = await prisma.aiSideUsageDay.groupBy({
    by: ['purpose', 'model', 'ownKey'],
    where: { day: { gte: firstDay, lte: lastDay } },
    _sum: {
      calls: true,
      unpricedCalls: true,
      inputTokens: true,
      outputTokens: true,
      costMicroUsd: true,
    },
  });

  const rows = new Map<string, AiUsageSideRow>();
  for (const { purpose, model, ownKey, _sum: sum } of groups) {
    if (!isSidePurpose(purpose)) continue;
    const key = `${purpose} ${model}`;
    const row = rows.get(key) ?? {
      purpose,
      model,
      calls: 0,
      unpricedCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      ownKeyMicroUsd: 0,
    };
    row.calls += sum.calls ?? 0;
    row.unpricedCalls += sum.unpricedCalls ?? 0;
    row.inputTokens += Number(sum.inputTokens ?? 0);
    row.outputTokens += Number(sum.outputTokens ?? 0);
    row.costMicroUsd += sum.costMicroUsd ?? 0;
    if (ownKey) row.ownKeyMicroUsd += sum.costMicroUsd ?? 0;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.costMicroUsd - a.costMicroUsd || b.calls - a.calls);
}
