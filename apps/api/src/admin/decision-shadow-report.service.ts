import { Inject, Injectable } from '@nestjs/common';

import {
  JEV_DECISION_MODEL,
  MEMORY_GATE_THRESHOLD,
  SEARCH_DROP_THRESHOLD,
  SEARCH_RELEVANT_THRESHOLD,
} from '@exocortex/ai';
import {
  DECISION_OUTCOMES,
  type DecisionOutcome,
  type DecisionShadowReport,
  type DecisionShadowReportQuery,
  type DecisionUseCase,
  memoryGateRecordDataSchema,
  SEARCH_SHADOW_TOP_K,
  searchRerankRecordDataSchema,
} from '@exocortex/contracts';
import {
  type DecisionOutcome as DecisionOutcomeColumn,
  decisionOutcomeOf,
  type DecisionUseCase as DecisionUseCaseColumn,
  decisionUseCaseOf,
  type PrismaClient,
} from '@exocortex/database';

import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The newest would-be skips the report names. */
const SKIPPED_SAMPLE = 10;

/** One record as the report reads it. */
export interface DecisionRecordRow {
  id: string;
  at: Date;
  useCase: DecisionUseCaseColumn;
  outcome: DecisionOutcomeColumn;
  workspaceId: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  costMicroUsd: number | null;
  confidence: number | null;
  data: unknown;
}

function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
}

function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

/** What every use case reports about its calls. */
function callFigures(rows: readonly DecisionRecordRow[]) {
  const outcomes = Object.fromEntries(DECISION_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
    DecisionOutcome,
    number
  >;
  for (const row of rows) outcomes[decisionOutcomeOf(row.outcome)] += 1;
  const decided = rows.filter((row) => row.outcome === 'DECIDED');
  const latencies = decided
    .map((row) => row.latencyMs)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const confidences = decided
    .map((row) => row.confidence)
    .filter((value): value is number => value !== null);
  return {
    calls: rows.length,
    outcomes,
    latencyMs:
      latencies.length === 0
        ? null
        : { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
    inputTokens: decided.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0),
    costMicroUsd: decided.reduce((sum, row) => sum + (row.costMicroUsd ?? 0), 0),
    costUnknownCalls: decided.filter((row) => row.costMicroUsd === null).length,
    meanConfidence:
      confidences.length === 0
        ? null
        : confidences.reduce((sum, value) => sum + value, 0) / confidences.length,
  };
}

function searchFigures(rows: readonly DecisionRecordRow[]): DecisionShadowReport['search'] {
  const byRank = Array.from({ length: SEARCH_SHADOW_TOP_K }, (_, index) => ({
    rank: index + 1,
    judged: 0,
    relevant: 0,
  }));
  let hitsJudged = 0;
  let hitsRelevant = 0;
  let hitsWouldDrop = 0;
  let keywordMatches = 0;
  let keywordMatchesJudgedIrrelevant = 0;
  let topHitWouldChange = 0;
  for (const row of rows) {
    const parsed = searchRerankRecordDataSchema.safeParse(row.data);
    if (!parsed.success || row.outcome !== 'DECIDED') continue;
    const { candidates } = parsed.data;
    if (candidates[0]?.wouldDrop === true) topHitWouldChange += 1;
    for (const candidate of candidates) {
      if (candidate.probability === null) continue;
      const relevant = candidate.probability >= SEARCH_RELEVANT_THRESHOLD;
      hitsJudged += 1;
      if (relevant) hitsRelevant += 1;
      if (candidate.wouldDrop) hitsWouldDrop += 1;
      if (candidate.keywordMatch) {
        keywordMatches += 1;
        if (candidate.probability < SEARCH_DROP_THRESHOLD) keywordMatchesJudgedIrrelevant += 1;
      }
      const slot = byRank[candidate.rank - 1];
      if (slot !== undefined) {
        slot.judged += 1;
        if (relevant) slot.relevant += 1;
      }
    }
  }
  return {
    ...callFigures(rows),
    threshold: SEARCH_DROP_THRESHOLD,
    hitsJudged,
    hitsRelevant,
    hitsWouldDrop,
    keywordMatches,
    keywordMatchesJudgedIrrelevant,
    topHitWouldChange,
    byRank: byRank.filter((slot) => slot.judged > 0),
  };
}

function memoryFigures(rows: readonly DecisionRecordRow[]): DecisionShadowReport['memory'] {
  let sessions = 0;
  let wouldSkip = 0;
  let skipNothing = 0;
  let skipWritten = 0;
  let passNothing = 0;
  let passWritten = 0;
  let savableCostMicroUsd = 0;
  const skippedSample: DecisionShadowReport['memory']['skippedSample'] = [];
  const newestFirst = [...rows].sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const row of newestFirst) {
    const parsed = memoryGateRecordDataSchema.safeParse(row.data);
    if (!parsed.success || parsed.data.wouldSkip === null) continue;
    const data = parsed.data;
    // Only a distillation that answered says whether there was anything to keep.
    const wrote = data.distillOutcome === 'written' || data.distillOutcome === 'write_failed';
    const nothing = data.distillOutcome === 'nothing_to_remember';
    if (!wrote && !nothing) continue;
    sessions += 1;
    if (data.wouldSkip) {
      wouldSkip += 1;
      if (nothing) {
        skipNothing += 1;
        savableCostMicroUsd += data.distillCostMicroUsd ?? 0;
      } else {
        skipWritten += 1;
      }
      if (skippedSample.length < SKIPPED_SAMPLE) {
        skippedSample.push({
          recordId: row.id,
          at: row.at.toISOString(),
          workspaceId: row.workspaceId,
          probability: data.probability,
          distillOutcome: data.distillOutcome,
          documentId: data.documentId,
        });
      }
    } else if (nothing) {
      passNothing += 1;
    } else {
      passWritten += 1;
    }
  }
  const calls = callFigures(rows);
  return {
    ...calls,
    threshold: MEMORY_GATE_THRESHOLD,
    sessions,
    wouldSkip,
    skipNothing,
    skipWritten,
    passNothing,
    passWritten,
    falseNegativeRate: ratio(skipWritten, skipWritten + passWritten),
    skipRate: ratio(wouldSkip, sessions),
    savableCostMicroUsd,
    gateCostMicroUsd: calls.costMicroUsd,
    skippedSample,
  };
}

/** The records of a window, added up per use case. Pure, for the tests. */
export function summarizeDecisionRecords(input: {
  rows: readonly DecisionRecordRow[];
  days: number;
  engineEnabled: boolean;
}): DecisionShadowReport {
  const of = (useCase: DecisionUseCase) =>
    input.rows.filter((row) => decisionUseCaseOf(row.useCase) === useCase);
  return {
    days: input.days,
    model: JEV_DECISION_MODEL,
    engineEnabled: input.engineEnabled,
    search: searchFigures(of('search_rerank')),
    memory: memoryFigures(of('memory_gate')),
  };
}

/**
 * What the decision engine's shadow records add up to (issue #108, ADR-127):
 * `GET /api/admin/decisions` and `exo_decision_shadow`. Deployment admins
 * only, because the records span every workspace; ids and numbers only.
 */
@Injectable()
export class DecisionShadowReportService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly settings: SettingsService,
  ) {}

  async report(query: DecisionShadowReportQuery): Promise<DecisionShadowReport> {
    const [rows, settings] = await Promise.all([
      this.prisma.decisionRecord.findMany({
        where: { at: { gte: new Date(Date.now() - query.days * DAY_MS) } },
        select: {
          id: true,
          at: true,
          useCase: true,
          outcome: true,
          workspaceId: true,
          latencyMs: true,
          inputTokens: true,
          costMicroUsd: true,
          confidence: true,
          data: true,
        },
      }),
      this.settings.get(),
    ]);
    return summarizeDecisionRecords({
      rows,
      days: query.days,
      engineEnabled: settings['ai.decisionsEnabled'],
    });
  }
}
