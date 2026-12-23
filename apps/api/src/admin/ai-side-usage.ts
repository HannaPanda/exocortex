import { AI_SIDE_PURPOSES, type AiSidePurpose, type AiUsageSideRow } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

function isSidePurpose(value: string): value is AiSidePurpose {
  return (AI_SIDE_PURPOSES as readonly string[]).includes(value);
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
  const firstDay = new Date(`${from.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const groups = await prisma.aiSideUsageDay.groupBy({
    by: ['purpose', 'model', 'ownKey'],
    where: { day: { gte: firstDay, lt: to } },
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
