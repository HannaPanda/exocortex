import { type PrismaClient, revokeAppDevices } from '@exocortex/database';

import { DAY_MS, type MaintenanceTask } from './context';

/**
 * How long an authorization code is kept after it expired. A code lives two
 * minutes; kept a day, a code exchanged again still finds the device it made
 * and ends it (ADR-138). Later than that a replayed code is simply unknown.
 */
export const APP_CODE_RETENTION_MS = DAY_MS;

/**
 * How long a revoked device's row is kept. It holds no token any more, only
 * when and why the sign-in ended (`revokedReason`), which is what somebody
 * asks about in the weeks after an unexpected sign-out. Nobody sees it in the
 * settings, which list live devices only.
 */
export const REVOKED_APP_DEVICE_RETENTION_MS = 90 * DAY_MS;

/** Rows removed per statement, and statements per kind and run. */
const BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 20;

/**
 * Removes rows in batches: `find` names up to `BATCH_SIZE` candidates and
 * `remove` deletes those of them that still match. Stops early once a batch
 * comes back short. Answers how many were removed.
 */
async function inBatches(
  find: () => Promise<string[]>,
  remove: (ids: string[]) => Promise<number>,
): Promise<number> {
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
    const ids = await find();
    if (ids.length === 0) break;
    removed += await remove(ids);
    if (ids.length < BATCH_SIZE) break;
  }
  return removed;
}

/**
 * Ends the live devices whose every refresh token has run out: they cannot
 * refresh any more, and their next attempt would end them with `expired`
 * anyway. Ended here, they leave the person's list of signed-in apps instead
 * of standing in it for ever. Nothing is published on the revocation channel:
 * a device's newest access token was issued with its newest refresh token and
 * lives fifteen minutes, so none of it can still be valid.
 */
async function endExpiredDevices(prisma: PrismaClient, now: Date): Promise<number> {
  let ended = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
    const devices = await prisma.appDevice.findMany({
      where: { revokedAt: null, refreshTokens: { none: { expiresAt: { gt: now } } } },
      select: { id: true, userId: true },
      orderBy: { createdAt: 'asc' },
      take: BATCH_SIZE,
    });
    for (const device of devices) {
      const ids = await prisma.$transaction((tx) =>
        revokeAppDevices(tx, {
          userId: device.userId,
          deviceId: device.id,
          reason: 'expired',
          now,
        }),
      );
      ended += ids.length;
    }
    if (devices.length < BATCH_SIZE) break;
  }
  return ended;
}

/**
 * Cleans up the native apps' sign-in (issue #437, ADR-138).
 *
 * Every refresh already sweeps its own device's expired tokens, so what is
 * left for this task is what nobody touches again: devices whose refresh
 * tokens all ran out (ended, see `endExpiredDevices`), expired access and
 * refresh tokens, codes a day after they expired, revoked devices after
 * `REVOKED_APP_DEVICE_RETENTION_MS`, and since issue #438 the decision
 * challenges an app never signed. Every delete repeats its condition, so a
 * row that changed between the read and the delete stays. Logs counts only.
 */
export const pruneAppSignIns: MaintenanceTask = async ({ prisma, logger, reportProgress }) => {
  await reportProgress(10, 'pruningAppSignIns');
  const now = new Date();
  const endedDevices = await endExpiredDevices(prisma, now);

  const accessTokens = await inBatches(
    async () =>
      (
        await prisma.appAccessToken.findMany({
          where: { expiresAt: { lt: now } },
          select: { id: true },
          take: BATCH_SIZE,
        })
      ).map((row) => row.id),
    async (ids) =>
      (
        await prisma.appAccessToken.deleteMany({
          where: { id: { in: ids }, expiresAt: { lt: now } },
        })
      ).count,
  );

  const refreshTokens = await inBatches(
    async () =>
      (
        await prisma.appRefreshToken.findMany({
          where: { expiresAt: { lt: now } },
          select: { id: true },
          take: BATCH_SIZE,
        })
      ).map((row) => row.id),
    async (ids) =>
      (
        await prisma.appRefreshToken.deleteMany({
          where: { id: { in: ids }, expiresAt: { lt: now } },
        })
      ).count,
  );

  const codesBefore = new Date(now.getTime() - APP_CODE_RETENTION_MS);
  const codes = await inBatches(
    async () =>
      (
        await prisma.appAuthorizationCode.findMany({
          where: { expiresAt: { lt: codesBefore } },
          select: { id: true },
          take: BATCH_SIZE,
        })
      ).map((row) => row.id),
    async (ids) =>
      (
        await prisma.appAuthorizationCode.deleteMany({
          where: { id: { in: ids }, expiresAt: { lt: codesBefore } },
        })
      ).count,
  );

  const devicesBefore = new Date(now.getTime() - REVOKED_APP_DEVICE_RETENTION_MS);
  const devices = await inBatches(
    async () =>
      (
        await prisma.appDevice.findMany({
          where: { revokedAt: { lt: devicesBefore } },
          select: { id: true },
          take: BATCH_SIZE,
        })
      ).map((row) => row.id),
    async (ids) =>
      (
        await prisma.appDevice.deleteMany({
          where: { id: { in: ids }, revokedAt: { lt: devicesBefore } },
        })
      ).count,
  );

  // A decision's challenge lives two minutes (issue #438, ADR-140); one the
  // app never signed is of no use to anyone once it ran out.
  const decisionChallenges = await inBatches(
    async () =>
      (
        await prisma.appDecisionChallenge.findMany({
          where: { expiresAt: { lt: now } },
          select: { id: true },
          take: BATCH_SIZE,
        })
      ).map((row) => row.id),
    async (ids) =>
      (
        await prisma.appDecisionChallenge.deleteMany({
          where: { id: { in: ids }, expiresAt: { lt: now } },
        })
      ).count,
  );

  await reportProgress(100, 'done');
  if (endedDevices + accessTokens + refreshTokens + codes + devices + decisionChallenges > 0) {
    logger.info('App sign-ins pruned', {
      endedDevices,
      accessTokens,
      refreshTokens,
      codes,
      devices,
      decisionChallenges,
    });
  }
};
