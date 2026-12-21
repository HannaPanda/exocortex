import { type PrismaTransactionClient } from './client';

/**
 * Why a signed-in app stopped being one (issue #434, ADR-138): the person
 * revoked it, the app signed out, a refresh token or a code was used twice,
 * its refresh token ran out, or the account was locked or switched off.
 */
export type AppDeviceRevocationReason =
  'person' | 'sign_out' | 'refresh_reuse' | 'code_reuse' | 'expired' | 'account_locked';

/**
 * Ends signed-in apps: marks the devices revoked and deletes every access
 * and refresh token they hold, in the caller's transaction. A token that
 * turns up later finds no row and is refused like any unknown one; the
 * device row stays as the record of when and why it ended. Answers the ids
 * of the devices it ended, which is what the caller publishes on the
 * revocation channel.
 */
export async function revokeAppDevices(
  tx: PrismaTransactionClient,
  input: { userId: string; deviceId?: string; reason: AppDeviceRevocationReason; now: Date },
): Promise<string[]> {
  const devices = await tx.appDevice.findMany({
    where: {
      userId: input.userId,
      revokedAt: null,
      ...(input.deviceId === undefined ? {} : { id: input.deviceId }),
    },
    select: { id: true },
  });
  const ids = devices.map((device) => device.id);
  if (ids.length === 0) return [];
  await tx.appDevice.updateMany({
    where: { id: { in: ids }, revokedAt: null },
    // Its key for signed decisions ends with it (issue #438, ADR-140): a
    // device signed in again is a new device, without a key.
    data: {
      revokedAt: input.now,
      revokedReason: input.reason,
      approvalsEnabled: false,
      keyEnrollmentOpenUntil: null,
      keyEnrollmentChallengeHash: null,
      keyEnrollmentChallengeExpiresAt: null,
    },
  });
  await tx.appAccessToken.deleteMany({ where: { deviceId: { in: ids } } });
  await tx.appRefreshToken.deleteMany({ where: { deviceId: { in: ids } } });
  await tx.appDeviceKey.deleteMany({ where: { deviceId: { in: ids } } });
  await tx.appDecisionChallenge.deleteMany({ where: { deviceId: { in: ids } } });
  return ids;
}
