import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import { NotificationPreferencesService } from './notification-preferences.service';

/**
 * What reaches a person's messenger is theirs to decide, not a run's (issue
 * #211, ADR-135): a run's token cannot switch any `TELEGRAM` pair, on or off,
 * and is refused before the database is asked. The security lab makes the
 * same attempt through the built-in AI (`security-lab/suite/telegram.spec.ts`).
 */

function untouchable(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, property) {
      throw new Error(`the database was reached (${String(property)}) before the refusal`);
    },
  });
}

const run = { userId: 'user_000000000001', sessionId: 'service:ai-tools' };

describe('NotificationPreferencesService', () => {
  it('refuses a run’s token every Telegram pair, whichever way it switches', async () => {
    const preferences = new NotificationPreferencesService(untouchable());
    for (const mode of ['OFF', 'IMMEDIATE'] as const) {
      for (const kind of ['AGENT', 'ATTENTION', 'AI_RUN', 'CALENDAR'] as const) {
        await expect(
          preferences.update(run, { kind, channel: 'TELEGRAM', mode }, {}),
        ).rejects.toMatchObject({ code: 'channel_from_run', status: 403 });
      }
    }
  });
});
