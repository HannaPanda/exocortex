import { type PrismaClient } from './client';

/**
 * Counts what only the application knows went wrong in the background (issue
 * #385, ADR-111), so the admins can be told from rows instead of a log.
 *
 * The shape matches `AiOpsObserver` in `@exocortex/ai` structurally; this
 * package does not import the AI package (ADR-020's port rule), and the
 * worker and the API hand one recorder to every provider they build.
 * Everything here is fire and forget: a recorder that cannot write reports
 * through `onError` and never fails the answer it watched.
 */
export interface OpsRecorder {
  modelNotCovered(event: { provider: string; model: string }): void;
  modelUnavailable(event: { provider: string; model: string }): void;
  modelAnswered(event: { provider: string; model: string }): void;
  fellBack(event: {
    from: string;
    to: string;
    model: string;
    fallbackModel: string;
    status: number | null;
    costMicroUsd: number | null;
  }): void;
  /** A memory capture or consolidation job could not finish (issue #385). */
  memoryJobFailed(event: { model: string | null }): void;
}

/** How long the list of models marked unreachable is trusted before it is read again. */
const UNAVAILABLE_CACHE_MS = 60_000;

export function createOpsRecorder(
  prisma: PrismaClient,
  onError: (what: string, error: unknown) => void,
): OpsRecorder {
  const record = (
    kind: 'SUBSCRIPTION_FALLBACK' | 'MODEL_NOT_COVERED' | 'MODEL_UNAVAILABLE' | 'MEMORY_JOB_FAILED',
    model: string | null,
    costMicroUsd: number | null = null,
    refusalStatus: number | null = null,
  ): Promise<void> =>
    prisma.opsEvent
      .create({ data: { kind, model, costMicroUsd, refusalStatus } })
      .then(() => undefined)
      .catch((error: unknown) => onError(`record ${kind}`, error));

  // Every answer asks whether its model was marked unreachable; this keeps
  // that question to one query a minute instead of one per turn.
  let marked = new Set<string>();
  let markedReadAt = 0;
  const unmark = async (model: string): Promise<void> => {
    if (Date.now() - markedReadAt > UNAVAILABLE_CACHE_MS) {
      markedReadAt = Date.now();
      const rows = await prisma.aiModel.findMany({
        where: { unavailableSince: { not: null } },
        select: { slug: true },
      });
      marked = new Set(rows.map((row) => row.slug));
    }
    if (!marked.has(model)) return;
    marked.delete(model);
    await prisma.aiModel.updateMany({
      where: { slug: model, unavailableSince: { not: null } },
      data: { unavailableSince: null, unavailableNotifiedAt: null },
    });
  };

  return {
    modelNotCovered: ({ model }) => void record('MODEL_NOT_COVERED', model),
    modelUnavailable: ({ model }) => {
      void record('MODEL_UNAVAILABLE', model);
      marked.add(model);
      void prisma.aiModel
        .updateMany({
          where: { slug: model, unavailableSince: null },
          data: { unavailableSince: new Date() },
        })
        .catch((error: unknown) => onError('mark a model unreachable', error));
    },
    modelAnswered: ({ model }) => {
      void unmark(model).catch((error: unknown) => onError('clear an unreachable model', error));
    },
    // 0 says the subscription never answered; NULL is left to older rows.
    fellBack: ({ model, costMicroUsd, status }) =>
      void record('SUBSCRIPTION_FALLBACK', model, costMicroUsd, status ?? 0),
    memoryJobFailed: ({ model }) => void record('MEMORY_JOB_FAILED', model),
  };
}
