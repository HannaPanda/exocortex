import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

/**
 * The challenge an app signs to decide an approval, a proposal or a question
 * (issue #438, ADR-140).
 *
 * The API issues it, the app shows the person what it binds and signs its
 * bytes with the device key after the person unlocked, and the API redeems
 * it once. The text is canonical on purpose: one line per field, in a fixed
 * order, `name:value`, separated by a single line feed, UTF-8, no trailing
 * line feed. The app signs exactly the bytes it was given and never builds
 * the text itself, so the two sides cannot disagree about a separator.
 *
 * Only the hash of the text is stored (`hashDecisionChallenge`). What the
 * decision does is read from the stored row when it is redeemed, never from
 * the text: the text is what the signature covers, the row is what is
 * decided.
 */

/** The first line, naming the format and its version. */
export const APP_DECISION_CHALLENGE_FORMAT = 'exocortex-app-decision/1';

/** How long a decision challenge may wait for its signature. */
export const APP_DECISION_CHALLENGE_TTL_SECONDS = 2 * 60;

/** How long the window stays open after the person switched approvals on in the browser. */
export const APP_KEY_ENROLLMENT_WINDOW_SECONDS = 10 * 60;

/** Bytes of randomness in an enrolment challenge (Android asks for at least 16). */
export const APP_KEY_ENROLLMENT_CHALLENGE_BYTES = 32;

export interface DecisionChallengeFields {
  nonce: string;
  userId: string;
  deviceId: string;
  subject: { kind: 'attention'; id: string } | { kind: 'changeset'; id: string };
  decision: 'answer' | 'apply' | 'reject';
  optionId: string | null;
  /** SHA-256 (hex) of the note the person wrote, never the note itself. */
  noteSha256: string | null;
  /** The changes a changeset decision covers, sorted. */
  changeIds: readonly string[];
  /** The hash a handed-in changeset is bound to (ADR-070). */
  changesetSha256: string | null;
  /** The hash of the refused call an approval runs (ADR-141); null for everything else. */
  callSha256: string | null;
  /** Every page the decision touches, at the revision the person saw. */
  pages: readonly { documentId: string; revision: string | null }[];
  issuedAt: Date;
  expiresAt: Date;
}

/** A fresh nonce: 32 random bytes, base64url. */
export function decisionNonce(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 of a note, the way the challenge names it. */
export function noteDigest(note: string | undefined | null): string | null {
  return note === undefined || note === null
    ? null
    : createHash('sha256').update(note, 'utf8').digest('hex');
}

/** No field value may hold a line break or start a second field. */
function clean(value: string): string {
  if (/[\r\n]/u.test(value)) throw new Error('A challenge field may not contain a line break');
  return value;
}

/** The canonical text of a decision challenge. */
export function renderDecisionChallenge(fields: DecisionChallengeFields): string {
  const pages = [...fields.pages]
    .sort((a, b) => (a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0))
    .map((page) => `${clean(page.documentId)}@${clean(page.revision ?? 'none')}`);
  const changes = [...fields.changeIds].sort();
  const lines = [
    APP_DECISION_CHALLENGE_FORMAT,
    `nonce:${clean(fields.nonce)}`,
    `user:${clean(fields.userId)}`,
    `device:${clean(fields.deviceId)}`,
    `subject:${fields.subject.kind}:${clean(fields.subject.id)}`,
    `decision:${fields.decision}`,
    `option:${fields.optionId === null ? '-' : clean(fields.optionId)}`,
    `note-sha256:${fields.noteSha256 ?? '-'}`,
    `changes:${changes.length === 0 ? '-' : changes.map(clean).join(',')}`,
    `changeset-sha256:${fields.changesetSha256 ?? '-'}`,
    // Only where there is one, so every other decision's text stays as it was.
    ...(fields.callSha256 === null ? [] : [`call-sha256:${clean(fields.callSha256)}`]),
    `pages:${pages.length === 0 ? '-' : pages.join(',')}`,
    `issued:${fields.issuedAt.toISOString()}`,
    `expires:${fields.expiresAt.toISOString()}`,
  ];
  return lines.join('\n');
}

/** What is stored of a challenge: SHA-256 of its UTF-8 bytes, hex. */
export function hashDecisionChallenge(text: string): string {
  return createHash('sha256').update(`exocortex-app-decision:${text}`, 'utf8').digest('hex');
}

/** SHA-256 of an enrolment challenge's bytes, hex: what the device row keeps. */
export function hashEnrollmentChallenge(bytes: Uint8Array): string {
  return createHash('sha256').update('exocortex-app-enrolment:').update(bytes).digest('hex');
}

/**
 * Whether `signature` is the device key's ECDSA P-256 signature with SHA-256
 * over the challenge's UTF-8 bytes. Android's `SHA256withECDSA` writes the
 * signature in DER; a raw 64-byte `r || s` is accepted as well, because some
 * libraries write that. Anything malformed is simply not a signature.
 */
export function verifyDecisionSignature(input: {
  publicKeySpki: Uint8Array;
  challenge: string;
  signature: Uint8Array;
}): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(input.publicKeySpki),
      format: 'der',
      type: 'spki',
    });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      return false;
    }
    const data = Buffer.from(input.challenge, 'utf8');
    const signature = Buffer.from(input.signature);
    if (signature.length === 64) {
      return verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    }
    return verify('sha256', data, { key, dsaEncoding: 'der' }, signature);
  } catch {
    // A key or a signature that does not parse proves nothing.
    return false;
  }
}
