import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';

/**
 * How Google's revocation list for attestation keys is fetched: the guarded
 * fetch of ADR-033/ADR-086 in production (public addresses only, judged at
 * the socket, nothing followed, a size cap), a stand-in in the tests.
 */
export const ATTESTATION_STATUS_FETCH = Symbol('ATTESTATION_STATUS_FETCH');
export type AttestationStatusFetch = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<Response>;

/** The one address it is read from, named in Google's documentation. */
export const ATTESTATION_STATUS_URL = 'https://android.googleapis.com/attestation/status';

/** A copy younger than this is used without asking again. */
const REFRESH_AFTER_MS = 60 * 60 * 1000;
/**
 * A copy older than this is no copy: switching approvals on, and handing a
 * key in, are refused until a fresh one arrives. Google answers with a
 * day's `max-age`, so a day is what the list itself promises to stay good.
 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
/** The list is about 200 KB today; ten times that is still a list. */
export const ATTESTATION_STATUS_MAX_BYTES = 8 * 1024 * 1024;

const statusSchema = z.object({
  entries: z.record(
    z.string().regex(/^[a-f1-9][a-f0-9]*$/u),
    z.object({ status: z.enum(['REVOKED', 'SUSPENDED']) }).loose(),
  ),
});

/** What the list says, as of when it was read. */
export interface RevocationSnapshot {
  fetchedAt: Date;
  /** Serials (lowercase hex, no leading zeros) that are revoked or suspended. */
  revoked: ReadonlySet<string>;
}

/**
 * Google's revocation list for Android attestation keys (issue #438,
 * ADR-140), kept in memory.
 *
 * Asked only when approvals are switched on and when a key is handed in,
 * never for a decision: a key that passed is the person's key until they
 * switch it off or sign the device out. A suspended entry counts as revoked,
 * because a key nobody can vouch for today is not one to start trusting.
 * Reading it costs nothing when the copy is under an hour old; past a day
 * with no fresh copy, the answer is `app_attestation_revocation_list_unavailable`.
 */
@Injectable()
export class AppAttestationRevocationsService {
  private snapshot: RevocationSnapshot | null = null;
  private pending: Promise<RevocationSnapshot | null> | null = null;

  constructor(
    @Inject(ATTESTATION_STATUS_FETCH) private readonly fetchStatus: AttestationStatusFetch,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** A copy young enough to decide with, or the refusal. */
  async current(now = new Date()): Promise<RevocationSnapshot> {
    const held = this.snapshot;
    if (held !== null && now.getTime() - held.fetchedAt.getTime() < REFRESH_AFTER_MS) return held;
    this.pending ??= this.refresh().finally(() => {
      this.pending = null;
    });
    const fresh = await this.pending;
    const usable = fresh ?? this.snapshot;
    if (usable === null || now.getTime() - usable.fetchedAt.getTime() > MAX_AGE_MS) {
      throw new AppError(
        'app_attestation_revocation_list_unavailable',
        'Google’s revocation list for attestation keys could not be read',
      );
    }
    return usable;
  }

  /** Forgets the copy; only the tests need this. */
  reset(): void {
    this.snapshot = null;
  }

  private async refresh(): Promise<RevocationSnapshot | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetchStatus(ATTESTATION_STATUS_URL, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        this.logger.warn('Attestation revocation list answered with an error', {
          status: response.status,
        });
        return null;
      }
      const parsed = statusSchema.safeParse(JSON.parse(await response.text()));
      if (!parsed.success) {
        this.logger.warn('Attestation revocation list had an unexpected shape');
        return null;
      }
      const snapshot: RevocationSnapshot = {
        fetchedAt: new Date(),
        revoked: new Set(Object.keys(parsed.data.entries)),
      };
      this.snapshot = snapshot;
      this.logger.info('Attestation revocation list read', { entries: snapshot.revoked.size });
      return snapshot;
    } catch (error) {
      this.logger.warn('Attestation revocation list could not be read', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
