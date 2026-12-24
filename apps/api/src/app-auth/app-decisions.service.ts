import { Inject, Injectable } from '@nestjs/common';

import {
  APP_ATTESTATION_DEBUG_PACKAGE,
  APP_DECISION_CHALLENGE_TTL_SECONDS,
  decisionNonce,
  hashDecisionChallenge,
  noteDigest,
  renderDecisionChallenge,
  verifyDecisionSignature,
} from '@exocortex/auth';
import {
  type AppDecisionChallengeRequest,
  type AppDecisionChallengeResponse,
  type AppDecisionRequest,
  type AppDecisionResponse,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AttentionService } from '../attention/attention.service';
import { parseSubject } from '../attention/attention-subject';
import { ChangesetsService } from '../changesets/changesets.service';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';
import { type WorkItemActor } from '../work-items/work-item-actor';

import { decodeBase64 } from './app-approvals.service';

const SECOND = 1000;
/** Open challenges one device may hold at once; the oldest go first. */
const MAX_OPEN_CHALLENGES = 20;

interface BoundPage {
  documentId: string;
  revision: string | null;
}

/**
 * Deciding in the app, signed (issue #438, ADR-140).
 *
 * Two steps. The app asks for a challenge naming what it wants to decide;
 * the API binds it to the person, the device, the item, the chosen option or
 * apply and reject, the changes, the pages with the revision each has now,
 * and a nonce, stores the hash of its canonical text and answers the text.
 * The person confirms on the phone, the Keystore signs the text with the
 * device key, and the app sends text and signature back.
 *
 * Redeeming deletes the row first, so a challenge decides once whatever
 * follows. Then the expiry, the device, its revocation, its switch and its
 * key are read again, the signature is checked, and every page must still
 * stand at the revision the person saw. Only then is the decision made, by
 * the same service call the browser's click makes, as the person, with the
 * path `app_signature`: every check of that call (membership, recipient,
 * the option, the binding of an approval to its pages, a proposal's own
 * revisions, the right to write each page) holds unchanged. Nothing here
 * decides anything by itself, and the app token alone never reaches it.
 */
@Injectable()
export class AppDecisionsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly attention: AttentionService,
    private readonly changesets: ChangesetsService,
    private readonly settings: SettingsService,
  ) {}

  async challenge(input: {
    userId: string;
    deviceId: string;
    request: AppDecisionChallengeRequest;
  }): Promise<AppDecisionChallengeResponse> {
    await this.assertDeviceMayDecide(input.deviceId);
    const { request } = input;
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + APP_DECISION_CHALLENGE_TTL_SECONDS * SECOND);

    const bound =
      request.kind === 'attention'
        ? await this.bindAttention(input.userId, request)
        : await this.bindChangeset(input.userId, request);

    const text = renderDecisionChallenge({
      nonce: decisionNonce(),
      userId: input.userId,
      deviceId: input.deviceId,
      subject: bound.subject,
      decision: bound.decision,
      optionId: bound.optionId,
      noteSha256: noteDigest(request.note),
      changeIds: bound.changeIds,
      changesetSha256: bound.changesetHash,
      callSha256: bound.callHash,
      pages: bound.pages,
      issuedAt,
      expiresAt,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.appDecisionChallenge.deleteMany({
        where: { deviceId: input.deviceId, expiresAt: { lte: issuedAt } },
      });
      const open = await tx.appDecisionChallenge.findMany({
        where: { deviceId: input.deviceId },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
        skip: MAX_OPEN_CHALLENGES - 1,
      });
      if (open.length > 0) {
        await tx.appDecisionChallenge.deleteMany({
          where: { id: { in: open.map((row) => row.id) } },
        });
      }
      await tx.appDecisionChallenge.create({
        data: {
          challengeHash: hashDecisionChallenge(text),
          userId: input.userId,
          deviceId: input.deviceId,
          subjectKind: bound.subject.kind,
          attentionItemId: bound.subject.kind === 'attention' ? bound.subject.id : null,
          changesetId: bound.subject.kind === 'changeset' ? bound.subject.id : null,
          decision: bound.decision,
          optionId: bound.optionId,
          note: request.note ?? null,
          changeIds: [...bound.changeIds],
          changesetHash: bound.changesetHash,
          callHash: bound.callHash,
          pages: bound.pages as unknown as Prisma.InputJsonValue,
          expiresAt,
        },
      });
    });

    return {
      challenge: text,
      expiresAt: expiresAt.toISOString(),
      subject: bound.subject,
      decision: bound.decision,
      optionId: bound.optionId,
      changeIds: [...bound.changeIds].sort(),
      pages: bound.pages,
    };
  }

  async decide(input: {
    userId: string;
    deviceId: string;
    request: AppDecisionRequest;
    correlationId: string;
  }): Promise<AppDecisionResponse> {
    const now = new Date();
    // Claimed first: of two presentations, exactly one deletes the row, and a
    // challenge that fails any check below never answers again.
    const row = await this.claim(hashDecisionChallenge(input.request.challenge));
    if (row === null) throw challengeInvalid();
    if (row.deviceId !== input.deviceId || row.userId !== input.userId) throw challengeInvalid();
    if (row.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        'app_decision_challenge_expired',
        'The challenge ran out before it was signed',
      );
    }

    const device = await this.prisma.appDevice.findUnique({
      where: { id: input.deviceId },
      select: {
        revokedAt: true,
        approvalsEnabled: true,
        user: { select: { disabledAt: true } },
        decisionKey: { select: { publicKey: true, packageName: true } },
      },
    });
    if (device === null || device.revokedAt !== null || device.user.disabledAt !== null) {
      throw new AppError('app_device_revoked', 'This device is signed out');
    }
    if (!device.approvalsEnabled) throw approvalsOff();
    if (device.decisionKey === null) throw noKey();
    await this.assertKeyStillAdmitted(input.deviceId, device.decisionKey.packageName);
    const valid = verifyDecisionSignature({
      publicKeySpki: device.decisionKey.publicKey,
      challenge: input.request.challenge,
      signature: decodeBase64(input.request.signature),
    });
    if (!valid) {
      this.logger.info('App decision refused: signature', { appDeviceId: input.deviceId });
      throw new AppError(
        'app_decision_signature_invalid',
        'The signature is not the device key’s signature over this challenge',
      );
    }

    await this.assertUnchanged(row);

    // The person, on their own device, after unlocking it for this one
    // decision: the same actor the browser's click is, said as what it is.
    const actor: WorkItemActor = { kind: 'human', userId: input.userId, agentLabel: null };
    let response: AppDecisionResponse;
    if (row.subjectKind === 'attention' && row.attentionItemId !== null) {
      const answered = await this.attention.resolve({
        attentionItemId: row.attentionItemId,
        actor,
        via: 'app_signature',
        request: {
          ...(row.optionId === null ? {} : { optionId: row.optionId }),
          ...(row.note === null ? {} : { note: row.note }),
        },
        correlationId: input.correlationId,
      });
      response = { kind: 'attention', attentionItem: answered.attentionItem };
    } else if (row.subjectKind === 'changeset' && row.changesetId !== null) {
      const request = {
        ...(row.changeIds.length === 0 ? {} : { changeIds: row.changeIds }),
        ...(row.note === null ? {} : { note: row.note }),
      };
      const decided =
        row.decision === 'apply'
          ? await this.changesets.apply({
              changesetId: row.changesetId,
              actor,
              via: 'app_signature',
              request,
              correlationId: input.correlationId,
            })
          : await this.changesets.reject({
              changesetId: row.changesetId,
              actor,
              via: 'app_signature',
              request,
              correlationId: input.correlationId,
            });
      response = { kind: 'changeset', ...decided };
    } else {
      throw challengeInvalid();
    }

    await this.prisma.appDevice.updateMany({
      where: { id: input.deviceId },
      data: { lastDecisionAt: now },
    });
    this.logger.info('Decision made in the app', {
      userId: input.userId,
      appDeviceId: input.deviceId,
      subjectKind: row.subjectKind,
      decision: row.decision,
    });
    return response;
  }

  /**
   * A debug build's key decides only while the development switch is on.
   * Switching it off deletes those keys, and this is the belt under that: a
   * key that was being stored while the switch went off is refused here,
   * and deleted, instead of deciding with the switch off.
   */
  private async assertKeyStillAdmitted(deviceId: string, packageName: string): Promise<void> {
    if (packageName !== APP_ATTESTATION_DEBUG_PACKAGE) return;
    if ((await this.settings.get())['apps.debugAttestationAllowed']) return;
    await this.prisma.appDeviceKey.deleteMany({ where: { deviceId } });
    throw noKey();
  }

  /** Approvals switched on, a key handed in, the device signed in. */
  private async assertDeviceMayDecide(deviceId: string): Promise<void> {
    const device = await this.prisma.appDevice.findUnique({
      where: { id: deviceId },
      select: {
        revokedAt: true,
        approvalsEnabled: true,
        decisionKey: { select: { packageName: true } },
      },
    });
    if (device === null || device.revokedAt !== null) {
      throw new AppError('app_device_revoked', 'This device is signed out');
    }
    if (!device.approvalsEnabled) throw approvalsOff();
    if (device.decisionKey === null) throw noKey();
    await this.assertKeyStillAdmitted(deviceId, device.decisionKey.packageName);
  }

  /**
   * An item the person may read and that is still open; the pages it is
   * bound to at their revision now. An approval of a proposal is that
   * proposal's decision (ADR-119), so it is refused here as it would be on
   * answering, and the app decides the changeset instead.
   */
  private async bindAttention(
    userId: string,
    request: Extract<AppDecisionChallengeRequest, { kind: 'attention' }>,
  ) {
    const { attentionItem } = await this.attention.get({
      attentionItemId: request.attentionItemId,
      userId,
    });
    if (attentionItem.status !== 'open') {
      throw new AppError('attention_item_settled', 'The item is already settled');
    }
    const stored = await this.prisma.attentionItem.findUnique({
      where: { id: request.attentionItemId },
      select: { subject: true },
    });
    const subject = parseSubject(stored?.subject ?? null);
    if (subject?.kind === 'changeset') {
      throw new AppError(
        'attention_changeset_undecided',
        'Decide the changeset (apply or reject); that settles this item',
        { changesetId: subject.changesetId },
      );
    }
    const callHash = subject?.kind === 'call' ? subject.hash : null;
    assertCallWasShown(callHash, request.callSha256);
    const pageIds = subject?.kind === 'pages' ? subject.pages.map((page) => page.documentId) : [];
    return {
      subject: { kind: 'attention' as const, id: request.attentionItemId },
      decision: 'answer' as const,
      optionId: request.optionId ?? null,
      changeIds: [] as string[],
      changesetHash: null,
      callHash,
      pages: await this.revisions(pageIds),
    };
  }

  /**
   * A handed-in changeset the person may decide, its pending changes (all,
   * or the chosen ones), and the pages they write at their revision now.
   */
  private async bindChangeset(
    userId: string,
    request: Extract<AppDecisionChallengeRequest, { kind: 'changeset' }>,
  ) {
    // Reading it as the person is the access check: another person's chat
    // proposal answers `not_found` here as everywhere (ADR-119 addendum).
    await this.changesets.get({ changesetId: request.changesetId, userId });
    const row = await this.prisma.changeset.findUniqueOrThrow({
      where: { id: request.changesetId },
      select: {
        submittedAt: true,
        closedAt: true,
        contentHash: true,
        changes: { select: { id: true, status: true, documentId: true } },
      },
    });
    if (row.submittedAt === null) {
      throw new AppError('changeset_not_draft', 'A draft is decided only once it is handed in', {
        status: 'draft',
      });
    }
    if (row.closedAt !== null) {
      throw new AppError('changeset_closed', 'Every change of this changeset is decided');
    }
    const wanted = request.changeIds;
    const known = new Set(row.changes.map((change) => change.id));
    for (const id of wanted ?? []) {
      if (!known.has(id)) throw AppError.notFound('Change');
    }
    const selected = row.changes.filter(
      (change) =>
        change.status === 'PENDING' && (wanted === undefined || wanted.includes(change.id)),
    );
    const pageIds = selected
      .map((change) => change.documentId)
      .filter((id): id is string => id !== null);
    return {
      subject: { kind: 'changeset' as const, id: request.changesetId },
      decision: request.decision,
      optionId: null,
      changeIds: wanted === undefined ? [] : [...wanted],
      changesetHash: row.contentHash,
      callHash: null,
      pages: await this.revisions(pageIds),
    };
  }

  /** The revision each page stands at now (`DocumentContent.yjsUpdatedAt`, issue #120). */
  private async revisions(documentIds: readonly string[]): Promise<BoundPage[]> {
    const ids = [...new Set(documentIds)];
    if (ids.length === 0) return [];
    const rows = await this.prisma.document.findMany({
      where: { id: { in: ids } },
      select: { id: true, content: { select: { yjsUpdatedAt: true } } },
    });
    const byId = new Map(
      rows.map((row) => [row.id, row.content?.yjsUpdatedAt.toISOString() ?? null]),
    );
    return ids.map((documentId) => ({ documentId, revision: byId.get(documentId) ?? null }));
  }

  /**
   * Every page the decision touches still stands where the person saw it,
   * and a proposal or a refused call still hashes the same: otherwise nothing
   * is decided.
   */
  private async assertUnchanged(row: ClaimedChallenge): Promise<void> {
    const bound = parseBoundPages(row.pages);
    const now = await this.revisions(bound.map((page) => page.documentId));
    const moved = bound.filter(
      (page) =>
        now.find((entry) => entry.documentId === page.documentId)?.revision !== page.revision,
    );
    let changesetMoved = false;
    if (row.subjectKind === 'changeset' && row.changesetId !== null) {
      const changeset = await this.prisma.changeset.findUnique({
        where: { id: row.changesetId },
        select: { contentHash: true },
      });
      changesetMoved = changeset === null || changeset.contentHash !== row.changesetHash;
    }
    const callMoved = await this.callMoved(row);
    if (moved.length > 0 || changesetMoved || callMoved) {
      const what = callMoved ? 'The call' : 'A page';
      throw new AppError(
        'app_decision_revision_changed',
        `${what} this decision is about changed after the challenge was issued; nothing was decided`,
        { documentIds: moved.map((page) => page.documentId) },
      );
    }
  }

  /**
   * Whether the item is about another call than the one the person signed for
   * (ADR-141). Nothing rewrites a frozen call, so this is the belt under that.
   */
  private async callMoved(row: ClaimedChallenge): Promise<boolean> {
    if (row.attentionItemId === null) return false;
    const item = await this.prisma.attentionItem.findUnique({
      where: { id: row.attentionItemId },
      select: { subject: true },
    });
    const subject = parseSubject(item?.subject ?? null);
    return (subject?.kind === 'call' ? subject.hash : null) !== row.callHash;
  }

  private async claim(challengeHash: string): Promise<ClaimedChallenge | null> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.appDecisionChallenge.findUnique({ where: { challengeHash } });
      if (found === null) return null;
      const deleted = await tx.appDecisionChallenge.deleteMany({ where: { id: found.id } });
      return deleted.count === 1 ? found : null;
    });
  }
}

type ClaimedChallenge = NonNullable<
  Awaited<ReturnType<PrismaClient['appDecisionChallenge']['findUnique']>>
>;

/**
 * A refused call is decided where its values are seen (ADR-141), so the app
 * names the call it has shown by its hash. One that names none does not show
 * calls, and its person decides in the browser; one that names another call,
 * or a call for an item that has none, showed something else.
 */
function assertCallWasShown(stored: string | null, shown: string | undefined): void {
  if (stored === (shown ?? null)) return;
  if (stored !== null && shown === undefined) {
    throw new AppError(
      'app_decision_call_in_browser',
      'This app did not name the call it showed (callSha256); decide it in the browser, where its values are shown',
    );
  }
  throw new AppError(
    'app_decision_revision_changed',
    'The call the app showed is not the call this approval is about; nothing was decided',
  );
}

function parseBoundPages(value: Prisma.JsonValue): BoundPage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
    const { documentId, revision } = entry as Record<string, unknown>;
    if (typeof documentId !== 'string') return [];
    return [{ documentId, revision: typeof revision === 'string' ? revision : null }];
  });
}

function challengeInvalid(): AppError {
  return new AppError(
    'app_decision_challenge_invalid',
    'The challenge is unknown, used already, or belongs to another device',
  );
}

function approvalsOff(): AppError {
  return new AppError('app_approvals_off', 'Approvals in the app are switched off for this device');
}

function noKey(): AppError {
  return new AppError('app_decision_no_key', 'This device has no key for signed decisions');
}
