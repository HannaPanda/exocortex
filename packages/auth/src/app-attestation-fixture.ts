import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

/**
 * Synthetic Android attestation chains, for tests only (issue #438).
 *
 * Builds a root, an intermediate and a leaf the way an Android Keystore
 * would, with an attestation record in the leaf whose every field a test can
 * bend. Each call makes a fresh root with a fresh key, so a chain from here
 * verifies only against that root, which a test hands to the verifier through
 * the policy or to the API through its test seam (`APP_ATTESTATION_ROOTS`).
 * No production path takes a root from anywhere but the vendored list.
 *
 * Built with a small DER writer instead of a certificate library: Node signs
 * but does not issue certificates, and the record needs tags above 30 that a
 * library would have to be taught anyway.
 */

/* ------------------------------------------------------------- DER writer -- */

function lengthOf(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let rest = length;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(identifier: Buffer | number, content: Buffer): Buffer {
  const head = typeof identifier === 'number' ? Buffer.from([identifier]) : identifier;
  return Buffer.concat([head, lengthOf(content.length), content]);
}

const seq = (...items: Buffer[]): Buffer => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]): Buffer => tlv(0x31, Buffer.concat(items));
const octets = (bytes: Uint8Array): Buffer => tlv(0x04, Buffer.from(bytes));
const nullValue = (): Buffer => tlv(0x05, Buffer.alloc(0));
const bool = (value: boolean): Buffer => tlv(0x01, Buffer.from([value ? 0xff : 0x00]));
const utf8 = (text: string): Buffer => tlv(0x0c, Buffer.from(text, 'utf8'));

function integerBytes(value: number | bigint): Buffer {
  let hex = BigInt(value).toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  let bytes = Buffer.from(hex, 'hex');
  if ((bytes[0] ?? 0) & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return bytes;
}
const int = (value: number | bigint): Buffer => tlv(0x02, integerBytes(value));
const enumerated = (value: number): Buffer => tlv(0x0a, integerBytes(value));

function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const [first = 0, second = 0, ...rest] = parts;
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const group: number[] = [part & 0x7f];
    let remaining = Math.floor(part / 128);
    while (remaining > 0) {
      group.unshift((remaining & 0x7f) | 0x80);
      remaining = Math.floor(remaining / 128);
    }
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** `[n] EXPLICIT`: a constructed context tag of any number around one value. */
function explicit(tagNumber: number, inner: Buffer): Buffer {
  if (tagNumber < 31) return tlv(0xa0 | tagNumber, inner);
  const groups: number[] = [tagNumber & 0x7f];
  let rest = Math.floor(tagNumber / 128);
  while (rest > 0) {
    groups.unshift((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  return tlv(Buffer.from([0xbf, ...groups]), inner);
}

function generalizedTime(date: Date): Buffer {
  const text = `${date.toISOString().replace(/[-:T]/gu, '').slice(0, 14)}Z`;
  return tlv(0x18, Buffer.from(text, 'ascii'));
}

const ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const KEY_DESCRIPTION_OID = '1.3.6.1.4.1.11129.2.1.17';

/* ---------------------------------------------------------- certificates -- */

interface CertificateInput {
  serial: bigint;
  issuer: string;
  subject: string;
  subjectKey: KeyObject;
  issuerKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  ca: boolean;
  /** The attestation record's DER, for the leaf. */
  keyDescription?: Buffer;
}

const name = (commonName: string): Buffer => seq(set(seq(oid('2.5.4.3'), utf8(commonName))));

function certificate(input: CertificateInput): Buffer {
  const extensions: Buffer[] = [];
  if (input.ca) {
    extensions.push(seq(oid('2.5.29.19'), bool(true), octets(seq(bool(true)))));
    extensions.push(
      seq(oid('2.5.29.15'), bool(true), octets(tlv(0x03, Buffer.from([0x01, 0x06])))),
    );
  }
  if (input.keyDescription !== undefined) {
    extensions.push(seq(oid(KEY_DESCRIPTION_OID), octets(input.keyDescription)));
  }
  const tbs = seq(
    explicit(0, int(2)),
    int(input.serial),
    seq(oid(ECDSA_WITH_SHA256)),
    name(input.issuer),
    seq(generalizedTime(input.notBefore), generalizedTime(input.notAfter)),
    name(input.subject),
    input.subjectKey.export({ type: 'spki', format: 'der' }),
    ...(extensions.length > 0 ? [explicit(3, seq(...extensions))] : []),
  );
  const signature = sign('sha256', tbs, input.issuerKey);
  return seq(
    tbs,
    seq(oid(ECDSA_WITH_SHA256)),
    tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
}

/* ---------------------------------------------------------------- records -- */

/** Every field of the record a test may bend; the defaults are a good release key. */
export interface AttestationFixtureOptions {
  challenge: Uint8Array;
  packageName?: string;
  /** SHA-256 digests (hex) of the app's signing certificates in the record. */
  signatureDigests?: readonly string[];
  /** 0 software, 1 TEE, 2 StrongBox; both levels of the record. */
  securityLevel?: number;
  /** Per-use authentication as the Keystore writes it: a type and no timeout. */
  userAuthType?: number | null;
  authTimeout?: number | null;
  noAuthRequired?: boolean;
  algorithm?: number;
  ecCurve?: number;
  /** The key in the leaf; P-256 unless a test wants another. */
  leafCurve?: 'prime256v1' | 'secp384r1';
  deviceLocked?: boolean;
  verifiedBootState?: number;
  /** Serials of the intermediate and the leaf, so a test can revoke one. */
  intermediateSerial?: bigint;
  leafSerial?: bigint;
  /** Validity of the intermediate; defaults to a year around now. */
  intermediateNotAfter?: Date;
}

export interface AttestationFixture {
  /** Leaf first, root last, each DER. */
  chain: Buffer[];
  /** The root this chain ends at: what a test trusts. */
  rootPem: string;
  /** The leaf's private key: what the app's Keystore would sign with. */
  privateKey: KeyObject;
  intermediateSerial: bigint;
  leafSerial: bigint;
}

/** The SHA-256 digest a test uses as "the app's signing certificate". */
export function fixtureSigningDigest(label = 'exocortex-test-signing-certificate'): string {
  return createHash('sha256').update(label).digest('hex');
}

/** Builds a fresh root, an intermediate and an attested leaf. */
export function buildAttestationFixture(options: AttestationFixtureOptions): AttestationFixture {
  const now = new Date();
  const year = 365 * 24 * 60 * 60 * 1000;
  const root = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const intermediate = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leaf = generateKeyPairSync('ec', { namedCurve: options.leafCurve ?? 'prime256v1' });
  const level = options.securityLevel ?? 1;
  const intermediateSerial =
    options.intermediateSerial ?? BigInt(`0x${randomBytes(8).toString('hex')}`);
  const leafSerial = options.leafSerial ?? 1n;

  const enforced: Buffer[] = [
    explicit(1, set(int(2))),
    explicit(2, int(options.algorithm ?? 3)),
    explicit(10, int(options.ecCurve ?? 1)),
  ];
  if (options.noAuthRequired === true) enforced.push(explicit(503, nullValue()));
  const authType = options.userAuthType === undefined ? 3 : options.userAuthType;
  if (authType !== null) enforced.push(explicit(504, int(authType)));
  if (options.authTimeout !== undefined && options.authTimeout !== null) {
    enforced.push(explicit(505, int(options.authTimeout)));
  }
  enforced.push(explicit(702, int(0)));
  enforced.push(
    explicit(
      704,
      seq(
        octets(randomBytes(32)),
        bool(options.deviceLocked ?? true),
        enumerated(options.verifiedBootState ?? 0),
        octets(randomBytes(32)),
      ),
    ),
  );
  enforced.push(explicit(706, int(202612)));

  const applicationId = seq(
    set(seq(octets(Buffer.from(options.packageName ?? 'io.github.hannapanda.exocortex')), int(1))),
    set(
      ...(options.signatureDigests ?? [fixtureSigningDigest()]).map((hex) =>
        octets(Buffer.from(hex, 'hex')),
      ),
    ),
  );
  const software = [explicit(709, octets(applicationId))];
  // A software key has nothing in the hardware list; its rules are software's.
  const hardwareList = level === 0 ? seq() : seq(...enforced);
  const softwareList = level === 0 ? seq(...enforced, ...software) : seq(...software);

  const keyDescription = seq(
    int(300),
    enumerated(level),
    int(300),
    enumerated(level),
    octets(options.challenge),
    octets(Buffer.alloc(0)),
    softwareList,
    hardwareList,
  );

  const rootDer = certificate({
    serial: 7n,
    issuer: 'Test Attestation Root',
    subject: 'Test Attestation Root',
    subjectKey: root.publicKey,
    issuerKey: root.privateKey,
    notBefore: new Date(now.getTime() - year),
    notAfter: new Date(now.getTime() + 10 * year),
    ca: true,
  });
  const intermediateDer = certificate({
    serial: intermediateSerial,
    issuer: 'Test Attestation Root',
    subject: 'Test Attestation Intermediate',
    subjectKey: intermediate.publicKey,
    issuerKey: root.privateKey,
    notBefore: new Date(now.getTime() - year),
    notAfter: options.intermediateNotAfter ?? new Date(now.getTime() + year),
    ca: true,
  });
  const leafDer = certificate({
    serial: leafSerial,
    issuer: 'Test Attestation Intermediate',
    subject: 'Android Keystore Key',
    subjectKey: leaf.publicKey,
    issuerKey: intermediate.privateKey,
    notBefore: new Date(0),
    notAfter: new Date('2048-01-01T00:00:00Z'),
    ca: false,
    keyDescription,
  });
  const pem = `-----BEGIN CERTIFICATE-----\n${(rootDer.toString('base64').match(/.{1,64}/gu) ?? []).join('\n')}\n-----END CERTIFICATE-----\n`;
  return {
    chain: [leafDer, intermediateDer, rootDer],
    rootPem: pem,
    privateKey: leaf.privateKey,
    intermediateSerial,
    leafSerial,
  };
}
