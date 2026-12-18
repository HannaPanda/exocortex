import {
  DECISION_RECORD_RETENTION_DAYS,
  TOOL_USAGE_RETENTION_DAYS,
  toolUsageDay,
} from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { type AdminNotice, notifyAdmins, queueAdminTelegram } from './admin-notice';
import { type MaintenanceContext, type MaintenanceTask } from './context';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest a daily summary ever reaches back, whatever happened to the last one. */
const DIGEST_MAX_WINDOW_MS = 7 * DAY_MS;
/** How long operational events and notices are kept (issue #385). */
export const OPERATIONS_RETENTION_MS = 90 * DAY_MS;

/**
 * The models the admins hear about now because the subscription refused them
 * (issue #385): every model with a refusal in the last day that was not
 * already announced in the last day. A refusal older than a day cannot be
 * newer than a notice older than a day, so the two windows are the whole rule.
 */
export function modelsToTell(
  refusedRecently: readonly string[],
  toldRecently: readonly string[],
): string[] {
  const told = new Set(toldRecently);
  return [...new Set(refusedRecently)].filter((model) => !told.has(model)).sort();
}

/** The daily summary's notices, only for what happened (issue #385). */
export function digestNotices(input: {
  fallbacks: number;
  fallbackCostMicroUsd: number | null;
  memoryFailures: number;
}): AdminNotice[] {
  const notices: AdminNotice[] = [];
  if (input.fallbacks > 0) {
    notices.push({
      kind: 'SUBSCRIPTION_FALLBACK',
      message: 'ops.fallbackDigest',
      model: null,
      count: input.fallbacks,
      costMicroUsd: input.fallbackCostMicroUsd,
      tag: 'ops-fallback-digest',
      path: '/admin/nutzung',
    });
  }
  if (input.memoryFailures > 0) {
    notices.push({
      kind: 'MEMORY_JOB',
      message: 'ops.memoryDigest',
      model: null,
      count: input.memoryFailures,
      costMicroUsd: null,
      tag: 'ops-memory-digest',
      path: '/admin',
    });
  }
  return notices;
}

/**
 * The notices that cannot wait for the evening (issue #385, ADR-111): a model
 * the subscription does not cover, once per model and day, and a model nobody
 * serves any more, once until it answers again. Both are read from rows the
 * providers' observer wrote (`ops_event`, `ai_model.unavailableSince`).
 */
export const notifyOperations: MaintenanceTask = async (context) => {
  const { prisma } = context;
  const now = new Date();
  const since = new Date(now.getTime() - DAY_MS);
  const notices: AdminNotice[] = [];

  const refused = await prisma.opsEvent.findMany({
    where: { kind: 'MODEL_NOT_COVERED', occurredAt: { gte: since }, model: { not: null } },
    select: { model: true },
    distinct: ['model'],
  });
  if (refused.length > 0) {
    const told = await prisma.opsNotice.findMany({
      where: { kind: 'MODEL_NOT_COVERED', sentAt: { gte: since }, model: { not: null } },
      select: { model: true },
      distinct: ['model'],
    });
    const models = modelsToTell(
      refused.flatMap((row) => (row.model === null ? [] : [row.model])),
      told.flatMap((row) => (row.model === null ? [] : [row.model])),
    );
    for (const model of models) {
      notices.push({
        kind: 'MODEL_NOT_COVERED',
        message: 'ops.modelNotCovered',
        model,
        count: 0,
        costMicroUsd: null,
        tag: `ops-model-not-covered-${model}`,
        path: '/admin/ki-modelle',
      });
    }
  }

  const unreachable = await prisma.aiModel.findMany({
    where: { unavailableSince: { not: null }, unavailableNotifiedAt: null },
    select: { id: true, slug: true },
  });
  for (const model of unreachable) {
    // Claimed on the value read, so two overlapping sweeps announce it once.
    const claimed = await prisma.aiModel.updateMany({
      where: { id: model.id, unavailableSince: { not: null }, unavailableNotifiedAt: null },
      data: { unavailableNotifiedAt: now },
    });
    if (claimed.count === 0) continue;
    notices.push({
      kind: 'MODEL_UNAVAILABLE',
      message: 'ops.modelUnavailable',
      model: model.slug,
      count: 0,
      costMicroUsd: null,
      tag: `ops-model-unavailable-${model.slug}`,
      path: '/admin/ki-modelle',
    });
  }

  await notifyAdmins(context, notices);
  await tellHostAlerts(context);
};

/** An alert older than this is not claimed any more: the script fell back long ago. */
const HOST_ALERT_WITHIN_MS = DAY_MS;

/**
 * The host's own alerts, written by `scripts/host-alert.mjs` (issue #211,
 * ADR-135): each is claimed once, by setting `claimedAt` on the value read,
 * and then queued for every admin whose linked chat wants `HOST_ALERT`. A
 * script that waited too long claims it for its fallback instead, and then
 * this sweep finds nothing to claim, so an alert is never told twice.
 */
export async function tellHostAlerts(context: MaintenanceContext): Promise<number> {
  const { prisma, logger } = context;
  const base = context.appUrl.replace(/\/$/, '');
  const alerts = await prisma.hostAlert.findMany({
    where: { claimedAt: null, createdAt: { gte: new Date(Date.now() - HOST_ALERT_WITHIN_MS) } },
    orderBy: { createdAt: 'asc' },
    take: 20,
  });
  let told = 0;
  for (const alert of alerts) {
    const claimed = await prisma.hostAlert.updateMany({
      where: { id: alert.id, claimedAt: null },
      data: { claimedAt: new Date(), claimedBy: 'worker' },
    });
    if (claimed.count === 0) continue;
    try {
      const queued = await queueAdminTelegram(context, {
        occasion: 'HOST_ALERT',
        key: (userId) => `notice-host-${alert.id}-${userId}`,
        words: (locale) => {
          const t = serverTranslator(resolveLocale({ preference: locale }), 'channels');
          return {
            title: t(HOST_ALERT_TITLES[alert.source] ?? 'telegram.host.ciRed'),
            lines: [alert.subject, alert.detail],
          };
        },
        url: alert.url ?? (base.length === 0 ? null : `${base}/admin`),
      });
      await prisma.hostAlert.update({ where: { id: alert.id }, data: { queued } });
      told += 1;
      logger.info('Host alert queued for the admins', { source: alert.source, queued });
    } catch (error) {
      logger.warn('Could not queue a host alert', {
        source: alert.source,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return told;
}

const HOST_ALERT_TITLES: Readonly<
  Record<string, 'telegram.host.ciRed' | 'telegram.host.ciGreen' | 'telegram.host.backupFailed'>
> = {
  ci_red: 'telegram.host.ciRed',
  ci_green: 'telegram.host.ciGreen',
  backup_failed: 'telegram.host.backupFailed',
};

/**
 * The admins' evening summary (issue #385): answers a subscription refused and
 * OpenRouter served instead, with what OpenRouter said they cost, and memory
 * jobs that failed, each counted since the last summary. Nothing is sent for
 * a quiet day.
 */
export const sendOperationsDigest: MaintenanceTask = async (context) => {
  const { prisma } = context;
  const now = new Date();
  const last = await prisma.opsNotice.findFirst({
    where: { message: { in: ['ops.fallbackDigest', 'ops.memoryDigest'] } },
    orderBy: { sentAt: 'desc' },
    select: { sentAt: true },
  });
  const floor = new Date(now.getTime() - DIGEST_MAX_WINDOW_MS);
  const since =
    last === null ? new Date(now.getTime() - DAY_MS) : last.sentAt > floor ? last.sentAt : floor;
  const [fallbacks, memoryFailures] = await Promise.all([
    prisma.opsEvent.aggregate({
      where: { kind: 'SUBSCRIPTION_FALLBACK', occurredAt: { gt: since, lte: now } },
      _count: { _all: true },
      _sum: { costMicroUsd: true },
    }),
    prisma.opsEvent.count({
      where: { kind: 'MEMORY_JOB_FAILED', occurredAt: { gt: since, lte: now } },
    }),
  ]);
  await notifyAdmins(
    context,
    digestNotices({
      fallbacks: fallbacks._count._all,
      fallbackCostMicroUsd: fallbacks._sum.costMicroUsd,
      memoryFailures,
    }),
  );
};

/** Keeps the operational events, notices and host alerts for 90 days (issues #385, #211). */
export const pruneOperations: MaintenanceTask = async ({ prisma, logger }) => {
  const before = new Date(Date.now() - OPERATIONS_RETENTION_MS);
  const [events, notices, hostAlerts] = await Promise.all([
    prisma.opsEvent.deleteMany({ where: { occurredAt: { lt: before } } }),
    prisma.opsNotice.deleteMany({ where: { sentAt: { lt: before } } }),
    prisma.hostAlert.deleteMany({ where: { createdAt: { lt: before } } }),
  ]);
  if (events.count + notices.count + hostAlerts.count > 0) {
    logger.info('Old operational events pruned', {
      events: events.count,
      notices: notices.count,
      hostAlerts: hostAlerts.count,
    });
  }
};

/**
 * Keeps the tool usage days for 400 days (issue #402, ADR-125): a year and a
 * month, so a month can be held against the same month a year before. The
 * rows hold names and numbers only, so nothing about a person ages out here.
 */
export const pruneToolUsage: MaintenanceTask = async ({ prisma, logger }) => {
  const before = toolUsageDay(new Date(Date.now() - TOOL_USAGE_RETENTION_DAYS * DAY_MS));
  const pruned = await prisma.toolUsageDay.deleteMany({
    where: { day: { lt: new Date(`${before}T00:00:00.000Z`) } },
  });
  if (pruned.count > 0) logger.info('Old tool usage days pruned', { rows: pruned.count });
};

/**
 * Keeps the decision records for 180 days (issue #108, ADR-127): an
 * evaluation in shadow mode is read within weeks, and a half year leaves room
 * to compare a model build with the one before. Ids and numbers only.
 */
export const pruneDecisionRecords: MaintenanceTask = async ({ prisma, logger }) => {
  const before = new Date(Date.now() - DECISION_RECORD_RETENTION_DAYS * DAY_MS);
  const pruned = await prisma.decisionRecord.deleteMany({ where: { at: { lt: before } } });
  if (pruned.count > 0) logger.info('Old decision records pruned', { rows: pruned.count });
};
