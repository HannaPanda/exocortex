import { createHash, type KeyObject, X509Certificate } from 'node:crypto';

import {
  bytesEqual,
  DER_CLASS_CONTEXT,
  DER_TAG_NULL,
  DER_TAG_OCTET_STRING,
  DER_TAG_OID,
  DER_TAG_SEQUENCE,
  DER_TAG_SET,
  derBoolean,
  derChildren,
  DerError,
  type DerNode,
  derOctets,
  derSmallInteger,
  expectUniversal,
  readDer,
} from './app-attestation-der';
import { GOOGLE_ATTESTATION_ROOT_PEMS } from './app-attestation-roots';

/**
 * Android key attestation, checked when an app hands in the key it signs its
 * decisions with (issue #438, ADR-140).
 *
 * The app generates an EC P-256 key in the Android Keystore with a challenge
 * this server issued, and sends the certificate chain the Keystore made for
 * it, leaf first. The leaf carries the attestation record (extension
 * `1.3.6.1.4.1.11129.2.1.17`): which hardware holds the key, whether it may
 * only be used after the person unlocked, which app asked for it and how
 * that app is signed, and the challenge. The chain ends at one of Google's
 * roots, which is what makes the record the hardware's word rather than the
 * app's.
 *
 * Pure: certificates in, a verdict out. The trusted roots, the revocation
 * list, the expected challenge and the app's signing certificate come in as
 * a policy, so the production roots are never replaced by a test's and a
 * test never needs Google's.
 */

/** The OID of the attestation record, DER-encoded (1.3.6.1.4.1.11129.2.1.17). */
const KEY_DESCRIPTION_OID = Uint8Array.from([
  0x2b, 0x06, 0x01, 0x04, 0x01, 0xd6, 0x79, 0x02, 0x01, 0x11,
]);

/** The release build's package, and the debug build's (`applicationIdSuffix ".debug"`). */
export const APP_ATTESTATION_RELEASE_PACKAGE = 'io.github.hannapanda.exocortex';
export const APP_ATTESTATION_DEBUG_PACKAGE = 'io.github.hannapanda.exocortex.debug';

/** At most this many certificates in a chain; real ones have three to five. */
export const APP_ATTESTATION_MAX_CHAIN = 10;

/** `SecurityLevel` of the record. */
const SECURITY_TEE = 1;
const SECURITY_STRONGBOX = 2;

/** AuthorizationList tags (KeyMint `Tag`, without the type bits). */
const TAG_PURPOSE = 1;
const TAG_ALGORITHM = 2;
const TAG_EC_CURVE = 10;
const TAG_NO_AUTH_REQUIRED = 503;
const TAG_USER_AUTH_TYPE = 504;
const TAG_AUTH_TIMEOUT = 505;
const TAG_ORIGIN = 702;
const TAG_ROOT_OF_TRUST = 704;
const TAG_OS_PATCH_LEVEL = 706;
const TAG_ATTESTATION_APPLICATION_ID = 709;

/** KeyMint values the policy compares against. */
const ALGORITHM_EC = 3;
const EC_CURVE_P256 = 1;
const PURPOSE_SIGN = 2;
const ORIGIN_GENERATED = 0;
/** `HardwareAuthenticatorType`: password (device PIN, pattern) is 1, fingerprint 2. */
const AUTH_TYPE_MASK = 0x3;

export type AttestationSecurityLevel = 'software' | 'tee' | 'strongbox';
export type VerifiedBootState = 'verified' | 'self_signed' | 'unverified' | 'failed';

/**
 * Why a chain was refused, one word per kind of fault. The API names it in
 * `app_attestation_invalid`'s details; `fingerprint_missing` and the
 * revocation list have codes of their own.
 */
export type AttestationRefusal =
  | 'format'
  | 'chain'
  | 'root'
  | 'expired'
  | 'revoked'
  | 'challenge'
  | 'security_level'
  | 'key'
  | 'user_auth'
  | 'package'
  | 'signing_certificate'
  | 'fingerprint_missing';

export interface AttestationPolicy {
  /** The roots a release key's chain has to end at. Production: `googleAttestationRoots()`. */
  trustedRoots: readonly X509Certificate[];
  /** The bytes the server issued for this enrolment, which the record must carry. */
  challenge: Uint8Array;
  /** Whether a certificate's serial (lowercase hex, no leading zeros) is on the revocation list. */
  isRevoked: (serial: string) => boolean;
  /**
   * SHA-256 digests (lowercase hex) of the release build's signing
   * certificate. Empty means none is configured, and a release key is
   * refused with `fingerprint_missing` rather than accepted from any signer.
   */
  releaseSigningDigests: readonly string[];
  /**
   * Whether the installation's development switch is on: then the debug
   * build is accepted too, with a software key and any root, and only it.
   */
  allowDebugBuild: boolean;
  now: Date;
}

/** What a chain proves, once it passed. */
export interface AttestedKey {
  /** The key the app signs with, as DER SubjectPublicKeyInfo. */
  publicKeySpki: Buffer;
  securityLevel: AttestationSecurityLevel;
  packageName: string;
  attestationVersion: number;
  keyMintVersion: number;
  /** Whether the chain ends at one of the trusted roots (false only for a debug build). */
  rootTrusted: boolean;
  /** Recorded, never required: a person's own system is no reason to refuse them. */
  deviceLocked: boolean | null;
  verifiedBootState: VerifiedBootState | null;
  osPatchLevel: number | null;
}

export type AttestationVerdict =
  { ok: true; key: AttestedKey } | { ok: false; reason: AttestationRefusal };

/** Google's roots, parsed once. */
let googleRoots: readonly X509Certificate[] | null = null;
export function googleAttestationRoots(): readonly X509Certificate[] {
  googleRoots ??= GOOGLE_ATTESTATION_ROOT_PEMS.map((pem) => new X509Certificate(pem));
  return googleRoots;
}

/**
 * The key of Google's first root, which also signed the roots of 2016, 2019
 * and 2021. Google asks verifiers to keep trusting chains under it whatever
 * their certificates' validity says, because devices launched before 2021
 * carry factory keys whose certificates have expired; every other chain has
 * its validity checked.
 */
function legacyRootKeyHash(): string {
  const [first] = googleAttestationRoots();
  return first === undefined ? '' : spkiHash(first.publicKey);
}

/** A certificate serial the way the revocation list writes it: lowercase hex, no leading zeros. */
export function normalizeSerial(serial: string): string {
  const trimmed = serial.toLowerCase().replace(/^0+/u, '');
  return trimmed.length === 0 ? '0' : trimmed;
}

/** A signing certificate digest as stored: lowercase hex without separators. */
export function normalizeCertificateDigest(value: string): string | null {
  const hex = value.replace(/[:\s]/gu, '').toLowerCase();
  return /^[0-9a-f]{64}$/u.test(hex) ? hex : null;
}

/** A refusal, the shape every step answers with. */
const refuse = (reason: AttestationRefusal): AttestationVerdict => ({ ok: false, reason });

/**
 * Checks an attestation chain, leaf first, against the policy. Answers the
 * attested key, or the first fault found, in the order the faults are worth
 * telling apart: the shape, the chain and its root, revocation, the
 * challenge, then what the record says about the key and the app.
 */
export function verifyKeyAttestation(
  chainDer: readonly Uint8Array[],
  policy: AttestationPolicy,
): AttestationVerdict {
  const parsed = parseChain(chainDer);
  if (parsed === null) return refuse('format');
  const { certificates, record } = parsed;
  const root = verifiedRoot(certificates);
  if (root === null) return refuse('chain');

  const rootHash = spkiHash(root.publicKey);
  const rootTrusted = policy.trustedRoots.some(
    (trusted) => spkiHash(trusted.publicKey) === rootHash,
  );
  const packageName = packageOf(record);
  const debugBuild = packageName === APP_ATTESTATION_DEBUG_PACKAGE;
  const origin = originRefusal({ packageName, debugBuild, rootTrusted, policy });
  if (origin !== null) return refuse(origin);

  // Chains under the newer roots are provisioned remotely and short-lived;
  // their validity is part of what they say. The leaf's own validity is the
  // key's, set by the Keystore, and is not a statement of Google's.
  const checkValidity = rootTrusted && rootHash !== legacyRootKeyHash();
  if (checkValidity && certificates.slice(1).some((cert) => !validAt(cert, policy.now))) {
    return refuse('expired');
  }
  if (certificates.some((cert) => policy.isRevoked(normalizeSerial(cert.serialNumber)))) {
    return refuse('revoked');
  }
  if (!bytesEqual(record.challenge, policy.challenge)) return refuse('challenge');

  const hardware = isHardware(record);
  if (!hardware && !debugBuild) return refuse('security_level');
  // What the hardware enforces is in the hardware list; a software key has
  // nothing but the software list, which only a debug build may rely on.
  const enforced = hardware ? record.hardwareEnforced : record.softwareEnforced;
  const leafKey = certificates[0]?.publicKey;
  if (leafKey === undefined || !isP256(leafKey) || !keyIsP256Signer(enforced)) {
    return refuse('key');
  }
  if (!requiresAuthEveryUse(record)) return refuse('user_auth');
  const signer = debugBuild ? null : signerRefusal(record, policy.releaseSigningDigests);
  if (signer !== null) return refuse(signer);

  return {
    ok: true,
    key: attestedKey({ record, leafKey, packageName, rootTrusted, hardware }),
  };
}

/** The certificates and the leaf's record, or null for anything not shaped like a chain. */
function parseChain(
  chainDer: readonly Uint8Array[],
): { certificates: X509Certificate[]; record: KeyDescription } | null {
  if (chainDer.length < 2 || chainDer.length > APP_ATTESTATION_MAX_CHAIN) return null;
  try {
    const certificates = chainDer.map((der) => new X509Certificate(Buffer.from(der)));
    // The record belongs to the key it describes, the leaf, and nowhere
    // else: a record on an intermediate would be a CA vouching for itself.
    const [leafRecord, ...others] = chainDer.map((der) => attestationExtensionOf(der));
    if (leafRecord === undefined || leafRecord === null) return null;
    if (others.some((other) => other !== null)) return null;
    return { certificates, record: parseKeyDescription(leafRecord) };
  } catch (error) {
    if (error instanceof DerError || error instanceof TypeError || isOpenSslError(error)) {
      return null;
    }
    throw error;
  }
}

/** The root, once each certificate is shown to be signed by the next one. */
function verifiedRoot(certificates: readonly X509Certificate[]): X509Certificate | null {
  for (let index = 0; index + 1 < certificates.length; index += 1) {
    const child = certificates[index];
    const parent = certificates[index + 1];
    if (child === undefined || parent === undefined) return null;
    if (!child.checkIssued(parent) || !safeVerify(child, parent.publicKey)) return null;
  }
  const root = certificates.at(-1);
  return root !== undefined && safeVerify(root, root.publicKey) ? root : null;
}

/**
 * Which app, under which root. A debug build's chain may end anywhere: an
 * emulator's software key is signed by a root whose private key is public,
 * so trusting it would prove nothing. That is what the development switch
 * allows, and only for the debug build.
 */
function originRefusal(input: {
  packageName: string;
  debugBuild: boolean;
  rootTrusted: boolean;
  policy: AttestationPolicy;
}): AttestationRefusal | null {
  if (input.debugBuild) return input.policy.allowDebugBuild ? null : 'package';
  if (input.packageName !== APP_ATTESTATION_RELEASE_PACKAGE) return 'package';
  return input.rootTrusted ? null : 'root';
}

/** The release app, signed with a configured certificate and nothing else. */
function signerRefusal(
  record: KeyDescription,
  releaseSigningDigests: readonly string[],
): AttestationRefusal | null {
  if (releaseSigningDigests.length === 0) return 'fingerprint_missing';
  const allowed = new Set(releaseSigningDigests);
  const signed = record.applicationId?.signatureDigests ?? [];
  return signed.length > 0 && signed.every((digest) => allowed.has(digest))
    ? null
    : 'signing_certificate';
}

function isHardware(record: KeyDescription): boolean {
  return (
    record.attestationSecurityLevel >= SECURITY_TEE && record.keyMintSecurityLevel >= SECURITY_TEE
  );
}

function attestedKey(input: {
  record: KeyDescription;
  leafKey: KeyObject;
  packageName: string;
  rootTrusted: boolean;
  hardware: boolean;
}): AttestedKey {
  const { record } = input;
  const rootOfTrust = record.hardwareEnforced.rootOfTrust ?? record.softwareEnforced.rootOfTrust;
  const strongBox =
    record.attestationSecurityLevel === SECURITY_STRONGBOX &&
    record.keyMintSecurityLevel === SECURITY_STRONGBOX;
  return {
    publicKeySpki: input.leafKey.export({ type: 'spki', format: 'der' }),
    securityLevel: strongBox ? 'strongbox' : input.hardware ? 'tee' : 'software',
    packageName: input.packageName,
    attestationVersion: record.attestationVersion,
    keyMintVersion: record.keyMintVersion,
    rootTrusted: input.rootTrusted,
    deviceLocked: rootOfTrust?.deviceLocked ?? null,
    verifiedBootState: rootOfTrust?.verifiedBootState ?? null,
    osPatchLevel: record.hardwareEnforced.osPatchLevel ?? record.softwareEnforced.osPatchLevel,
  };
}

/* ---------------------------------------------------------------- parsing -- */

interface AuthorizationList {
  purposes: number[];
  algorithm: number | null;
  ecCurve: number | null;
  noAuthRequired: boolean;
  userAuthType: number | null;
  authTimeout: number | null;
  origin: number | null;
  rootOfTrust: { deviceLocked: boolean; verifiedBootState: VerifiedBootState | null } | null;
  osPatchLevel: number | null;
  applicationId: ApplicationId | null;
}

interface ApplicationId {
  packageNames: string[];
  /** SHA-256 of each signing certificate, lowercase hex. */
  signatureDigests: string[];
}

export interface KeyDescription {
  attestationVersion: number;
  attestationSecurityLevel: number;
  keyMintVersion: number;
  keyMintSecurityLevel: number;
  challenge: Uint8Array;
  softwareEnforced: AuthorizationList;
  hardwareEnforced: AuthorizationList;
  /** From whichever list carries it; the Keystore writes it into the software list. */
  applicationId: ApplicationId | null;
}

/** The attestation record's bytes in a certificate, or null when it carries none. */
export function attestationExtensionOf(certificateDer: Uint8Array): Uint8Array | null {
  const certificate = expectUniversal(readDer(certificateDer), DER_TAG_SEQUENCE);
  const [tbs] = derChildren(certificate);
  const tbsFields = derChildren(expectUniversal(tbs, DER_TAG_SEQUENCE));
  // Extensions are `[3] EXPLICIT`, the last optional field of the TBS.
  const extensionsWrapper = tbsFields.find(
    (field) => field.tagClass === DER_CLASS_CONTEXT && field.tagNumber === 3,
  );
  if (extensionsWrapper === undefined) return null;
  const [extensionList] = derChildren(extensionsWrapper);
  let found: Uint8Array | null = null;
  for (const extension of derChildren(expectUniversal(extensionList, DER_TAG_SEQUENCE))) {
    const parts = derChildren(expectUniversal(extension, DER_TAG_SEQUENCE));
    const id = expectUniversal(parts[0], DER_TAG_OID);
    if (!bytesEqual(id.content, KEY_DESCRIPTION_OID)) continue;
    if (found !== null) throw new DerError('The attestation extension appears twice');
    found = derOctets(parts.at(-1) ?? id);
  }
  return found;
}

/** Reads a `KeyDescription` (attestation versions 1 to 500 share these eight fields). */
export function parseKeyDescription(bytes: Uint8Array): KeyDescription {
  const fields = derChildren(expectUniversal(readDer(bytes), DER_TAG_SEQUENCE));
  if (fields.length < 8) throw new DerError('KeyDescription is too short');
  const [version, attLevel, kmVersion, kmLevel, challenge, , software, hardware] = fields;
  if (
    version === undefined ||
    attLevel === undefined ||
    kmVersion === undefined ||
    kmLevel === undefined ||
    challenge === undefined ||
    software === undefined ||
    hardware === undefined
  ) {
    throw new DerError('KeyDescription is incomplete');
  }
  const softwareEnforced = parseAuthorizationList(software);
  const hardwareEnforced = parseAuthorizationList(hardware);
  return {
    attestationVersion: derSmallInteger(version),
    attestationSecurityLevel: derSmallInteger(attLevel),
    keyMintVersion: derSmallInteger(kmVersion),
    keyMintSecurityLevel: derSmallInteger(kmLevel),
    challenge: derOctets(challenge),
    softwareEnforced,
    hardwareEnforced,
    applicationId: softwareEnforced.applicationId ?? hardwareEnforced.applicationId,
  };
}

function parseAuthorizationList(node: DerNode): AuthorizationList {
  const entries = new Map<number, DerNode>();
  for (const entry of derChildren(expectUniversal(node, DER_TAG_SEQUENCE))) {
    // Every field is `[n] EXPLICIT`: a constructed context tag around one value.
    if (entry.tagClass !== DER_CLASS_CONTEXT || !entry.constructed) {
      throw new DerError('AuthorizationList entry is not a context tag');
    }
    if (entries.has(entry.tagNumber)) throw new DerError('AuthorizationList repeats a tag');
    const inner = derChildren(entry);
    if (inner.length !== 1 || inner[0] === undefined) {
      throw new DerError('AuthorizationList entry holds more than one value');
    }
    entries.set(entry.tagNumber, inner[0]);
  }
  const integer = (tag: number): number | null => {
    const value = entries.get(tag);
    return value === undefined ? null : derSmallInteger(value);
  };
  const purposes = entries.get(TAG_PURPOSE);
  const noAuth = entries.get(TAG_NO_AUTH_REQUIRED);
  if (noAuth !== undefined) expectUniversal(noAuth, DER_TAG_NULL);
  const rootOfTrust = entries.get(TAG_ROOT_OF_TRUST);
  const applicationId = entries.get(TAG_ATTESTATION_APPLICATION_ID);
  return {
    purposes:
      purposes === undefined
        ? []
        : derChildren(expectUniversal(purposes, DER_TAG_SET)).map(derSmallInteger),
    algorithm: integer(TAG_ALGORITHM),
    ecCurve: integer(TAG_EC_CURVE),
    noAuthRequired: noAuth !== undefined,
    userAuthType: integer(TAG_USER_AUTH_TYPE),
    authTimeout: integer(TAG_AUTH_TIMEOUT),
    origin: integer(TAG_ORIGIN),
    rootOfTrust: rootOfTrust === undefined ? null : parseRootOfTrust(rootOfTrust),
    osPatchLevel: integer(TAG_OS_PATCH_LEVEL),
    applicationId:
      applicationId === undefined ? null : parseApplicationId(derOctets(applicationId)),
  };
}

const BOOT_STATES: readonly VerifiedBootState[] = [
  'verified',
  'self_signed',
  'unverified',
  'failed',
];

function parseRootOfTrust(node: DerNode): {
  deviceLocked: boolean;
  verifiedBootState: VerifiedBootState | null;
} {
  const [, locked, state] = derChildren(expectUniversal(node, DER_TAG_SEQUENCE));
  if (locked === undefined || state === undefined) throw new DerError('RootOfTrust is incomplete');
  return {
    deviceLocked: derBoolean(locked),
    verifiedBootState: BOOT_STATES[derSmallInteger(state)] ?? null,
  };
}

function parseApplicationId(bytes: Uint8Array): ApplicationId {
  const [infos, digests] = derChildren(expectUniversal(readDer(bytes), DER_TAG_SEQUENCE));
  if (infos === undefined || digests === undefined) {
    throw new DerError('AttestationApplicationId is incomplete');
  }
  const packageNames = derChildren(expectUniversal(infos, DER_TAG_SET)).map((info) => {
    const [name] = derChildren(expectUniversal(info, DER_TAG_SEQUENCE));
    return new TextDecoder('utf-8', { fatal: true }).decode(derOctets(name ?? info));
  });
  const signatureDigests = derChildren(expectUniversal(digests, DER_TAG_SET)).map((digest) =>
    Buffer.from(expectUniversal(digest, DER_TAG_OCTET_STRING).content).toString('hex'),
  );
  return { packageNames, signatureDigests };
}

/* ----------------------------------------------------------------- checks -- */

/**
 * The one package the record names. A record naming several (a shared user
 * id) or none is no app of ours.
 */
function packageOf(record: KeyDescription): string {
  const names = record.applicationId?.packageNames ?? [];
  return names.length === 1 ? (names[0] ?? '') : '';
}

/** An EC P-256 key, generated inside, for signing. */
function keyIsP256Signer(list: AuthorizationList): boolean {
  return (
    list.algorithm === ALGORITHM_EC &&
    list.ecCurve === EC_CURVE_P256 &&
    list.purposes.includes(PURPOSE_SIGN) &&
    list.origin === ORIGIN_GENERATED
  );
}

/**
 * The key signs only right after the person unlocked with fingerprint or
 * device credential, for each use: a user authentication type, no timeout
 * (per-use authentication is the absence of one), and "no authentication
 * required" nowhere. Read from the list matching the security level, and
 * "no authentication required" from both.
 */
function requiresAuthEveryUse(record: KeyDescription): boolean {
  const list = isHardware(record) ? record.hardwareEnforced : record.softwareEnforced;
  if (record.softwareEnforced.noAuthRequired || record.hardwareEnforced.noAuthRequired) {
    return false;
  }
  if (list.userAuthType === null || (list.userAuthType & AUTH_TYPE_MASK) === 0) return false;
  // A timeout in either list lets one unlock cover later signatures.
  return [record.hardwareEnforced.authTimeout, record.softwareEnforced.authTimeout].every(
    (timeout) => timeout === null || timeout === 0,
  );
}

function isP256(key: KeyObject): boolean {
  return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
}

function spkiHash(key: KeyObject): string {
  return createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
}

function validAt(certificate: X509Certificate, now: Date): boolean {
  const time = now.getTime();
  return (
    new Date(certificate.validFrom).getTime() <= time &&
    time <= new Date(certificate.validTo).getTime()
  );
}

function safeVerify(certificate: X509Certificate, key: KeyObject): boolean {
  try {
    return certificate.verify(key);
  } catch {
    // An algorithm this OpenSSL cannot check is a signature not checked.
    return false;
  }
}

function isOpenSslError(error: unknown): boolean {
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'string';
}
