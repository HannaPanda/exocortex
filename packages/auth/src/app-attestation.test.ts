import { randomBytes, X509Certificate } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  APP_ATTESTATION_DEBUG_PACKAGE,
  attestationExtensionOf,
  type AttestationPolicy,
  googleAttestationRoots,
  normalizeCertificateDigest,
  normalizeSerial,
  parseKeyDescription,
  verifyKeyAttestation,
} from './app-attestation';
import { DerError, readDer } from './app-attestation-der';
import {
  type AttestationFixtureOptions,
  buildAttestationFixture,
  fixtureSigningDigest,
} from './app-attestation-fixture';
import { GOOGLE_ATTESTATION_ROOT_PEMS } from './app-attestation-roots';

const challenge = randomBytes(32);

function attest(
  overrides: Partial<AttestationFixtureOptions> = {},
  policy: Partial<AttestationPolicy> = {},
) {
  const fixture = buildAttestationFixture({ challenge, ...overrides });
  const verdict = verifyKeyAttestation(fixture.chain, {
    trustedRoots: [new X509Certificate(fixture.rootPem)],
    challenge,
    isRevoked: () => false,
    releaseSigningDigests: [fixtureSigningDigest()],
    allowDebugBuild: false,
    now: new Date(),
    ...policy,
  });
  return { fixture, verdict };
}

describe('the vendored Google roots', () => {
  it('are exactly the three of 2026-12-21, byte for byte', () => {
    expect(
      GOOGLE_ATTESTATION_ROOT_PEMS.map((pem) => new X509Certificate(pem).fingerprint256),
    ).toEqual([
      'CE:DB:1C:B6:DC:89:6A:E5:EC:79:73:48:BC:E9:28:67:53:C2:B3:8E:E7:1C:E0:FB:E3:4A:9A:12:48:80:0D:FC',
      '6D:9D:B4:CE:6C:5C:0B:29:31:66:D0:89:86:E0:57:74:A8:77:6C:EB:52:5D:9E:43:29:52:0D:E1:2B:A4:BC:C0',
      '18:6B:2E:7E:EB:8D:5B:6A:64:4F:B6:CF:26:D0:3F:FE:D2:5C:80:3D:A1:FB:77:91:D7:98:DA:C3:90:C4:AE:28',
    ]);
    expect(googleAttestationRoots()).toHaveLength(3);
  });

  it('do not trust a test root', () => {
    const fixture = buildAttestationFixture({ challenge });
    const verdict = verifyKeyAttestation(fixture.chain, {
      trustedRoots: googleAttestationRoots(),
      challenge,
      isRevoked: () => false,
      releaseSigningDigests: [fixtureSigningDigest()],
      allowDebugBuild: false,
      now: new Date(),
    });
    expect(verdict).toEqual({ ok: false, reason: 'root' });
  });
});

describe('verifyKeyAttestation', () => {
  it('accepts a TEE key of the release app that needs the person for every use', () => {
    const { fixture, verdict } = attest();
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.key.securityLevel).toBe('tee');
    expect(verdict.key.packageName).toBe('io.github.hannapanda.exocortex');
    expect(verdict.key.rootTrusted).toBe(true);
    expect(verdict.key.deviceLocked).toBe(true);
    expect(verdict.key.verifiedBootState).toBe('verified');
    expect(verdict.key.publicKeySpki.length).toBeGreaterThan(60);
    expect(fixture.chain).toHaveLength(3);
  });

  it('names StrongBox when both levels say so', () => {
    const { verdict } = attest({ securityLevel: 2 });
    expect(verdict.ok && verdict.key.securityLevel).toBe('strongbox');
  });

  it('only records an unlocked bootloader, it does not refuse it', () => {
    const { verdict } = attest({ deviceLocked: false, verifiedBootState: 1 });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.key.deviceLocked).toBe(false);
      expect(verdict.key.verifiedBootState).toBe('self_signed');
    }
  });

  it.each([
    ['a chain whose root is not trusted', {}, { trustedRoots: googleAttestationRoots() }, 'root'],
    ['another challenge', {}, { challenge: randomBytes(32) }, 'challenge'],
    ['a software key', { securityLevel: 0 }, {}, 'security_level'],
    ['a key without user authentication', { userAuthType: null }, {}, 'user_auth'],
    ['a key unlocked for a while, not per use', { authTimeout: 300 }, {}, 'user_auth'],
    ['a key that needs no authentication', { noAuthRequired: true }, {}, 'user_auth'],
    ['another app', { packageName: 'com.example.other' }, {}, 'package'],
    [
      'the debug build while the switch is off',
      { packageName: APP_ATTESTATION_DEBUG_PACKAGE },
      {},
      'package',
    ],
    [
      'another signing certificate',
      { signatureDigests: [fixtureSigningDigest('someone else')] },
      {},
      'signing_certificate',
    ],
    [
      'a release key while no fingerprint is configured',
      {},
      { releaseSigningDigests: [] },
      'fingerprint_missing',
    ],
    ['an RSA key', { algorithm: 1 }, {}, 'key'],
    ['a P-384 key', { ecCurve: 2, leafCurve: 'secp384r1' as const }, {}, 'key'],
  ] as const)('refuses %s', (_label, overrides, policy, reason) => {
    expect(attest(overrides, policy).verdict).toEqual({ ok: false, reason });
  });

  it('refuses a key whose certificate is on the revocation list', () => {
    const { verdict } = attest(
      { intermediateSerial: 0x00ab12n },
      { isRevoked: (serial) => serial === 'ab12' },
    );
    expect(verdict).toEqual({ ok: false, reason: 'revoked' });
  });

  it('refuses an expired intermediate under a root other than the legacy RSA one', () => {
    const { verdict } = attest({ intermediateNotAfter: new Date(Date.now() - 1000) });
    expect(verdict).toEqual({ ok: false, reason: 'expired' });
  });

  it('refuses a chain in which one certificate was not signed by the next', () => {
    const first = buildAttestationFixture({ challenge });
    const second = buildAttestationFixture({ challenge });
    const chain = [first.chain[0], second.chain[1], second.chain[2]].filter(
      (entry): entry is Buffer => entry !== undefined,
    );
    const verdict = verifyKeyAttestation(chain, {
      trustedRoots: [new X509Certificate(second.rootPem)],
      challenge,
      isRevoked: () => false,
      releaseSigningDigests: [fixtureSigningDigest()],
      allowDebugBuild: false,
      now: new Date(),
    });
    expect(verdict).toEqual({ ok: false, reason: 'chain' });
  });

  it('refuses garbage, a single certificate and a chain without a record', () => {
    const base = {
      trustedRoots: googleAttestationRoots(),
      challenge,
      isRevoked: () => false,
      releaseSigningDigests: [fixtureSigningDigest()],
      allowDebugBuild: false,
      now: new Date(),
    };
    expect(verifyKeyAttestation([randomBytes(40), randomBytes(40)], base)).toEqual({
      ok: false,
      reason: 'format',
    });
    const { fixture } = attest();
    expect(verifyKeyAttestation(fixture.chain.slice(0, 1), base)).toEqual({
      ok: false,
      reason: 'format',
    });
    expect(verifyKeyAttestation(fixture.chain.slice(1), base)).toEqual({
      ok: false,
      reason: 'format',
    });
  });

  describe('with the development switch on', () => {
    it('accepts a software key of the debug build from any root', () => {
      const { verdict } = attest(
        { securityLevel: 0, packageName: APP_ATTESTATION_DEBUG_PACKAGE, signatureDigests: [] },
        { allowDebugBuild: true, trustedRoots: googleAttestationRoots() },
      );
      expect(verdict.ok).toBe(true);
      if (verdict.ok) {
        expect(verdict.key.securityLevel).toBe('software');
        expect(verdict.key.rootTrusted).toBe(false);
      }
    });

    it('never accepts a software key of the release build', () => {
      const { verdict } = attest({ securityLevel: 0 }, { allowDebugBuild: true });
      expect(verdict).toEqual({ ok: false, reason: 'security_level' });
    });

    it('still asks the debug build for per-use authentication and the challenge', () => {
      const debug = { packageName: APP_ATTESTATION_DEBUG_PACKAGE, securityLevel: 0 };
      expect(attest({ ...debug, userAuthType: null }, { allowDebugBuild: true }).verdict).toEqual({
        ok: false,
        reason: 'user_auth',
      });
      expect(attest(debug, { allowDebugBuild: true, challenge: randomBytes(32) }).verdict).toEqual({
        ok: false,
        reason: 'challenge',
      });
    });
  });
});

describe('the parser', () => {
  it('reads the record of a leaf', () => {
    const { fixture } = attest();
    const leaf = fixture.chain[0];
    if (leaf === undefined) throw new Error('no leaf');
    const record = attestationExtensionOf(leaf);
    expect(record).not.toBeNull();
    const parsed = parseKeyDescription(record ?? new Uint8Array());
    expect(parsed.attestationVersion).toBe(300);
    expect(parsed.attestationSecurityLevel).toBe(1);
    expect(Buffer.from(parsed.challenge).equals(challenge)).toBe(true);
    expect(parsed.hardwareEnforced.userAuthType).toBe(3);
    expect(parsed.hardwareEnforced.authTimeout).toBeNull();
    expect(parsed.applicationId?.packageNames).toEqual(['io.github.hannapanda.exocortex']);
    expect(parsed.applicationId?.signatureDigests).toEqual([fixtureSigningDigest()]);
  });

  it('finds no record in a certificate without one', () => {
    const { fixture } = attest();
    const root = fixture.chain[2];
    if (root === undefined) throw new Error('no root');
    expect(attestationExtensionOf(root)).toBeNull();
  });

  it('refuses indefinite lengths, truncation and trailing bytes', () => {
    expect(() => readDer(Uint8Array.from([0x30, 0x80, 0x00, 0x00]))).toThrow(DerError);
    expect(() => readDer(Uint8Array.from([0x04, 0x05, 0x01]))).toThrow(DerError);
    expect(() => readDer(Uint8Array.from([0x05, 0x00, 0x00]))).toThrow(DerError);
  });

  it('reads high tag numbers', () => {
    // [709] EXPLICIT NULL: 0xbf 0x85 0x45, length 2, NULL.
    const node = readDer(Uint8Array.from([0xbf, 0x85, 0x45, 0x02, 0x05, 0x00]));
    expect(node.tagNumber).toBe(709);
    expect(node.tagClass).toBe(2);
  });
});

describe('normalisation', () => {
  it('writes serials the way the revocation list does', () => {
    expect(normalizeSerial('00F1C172A699EAF51D')).toBe('f1c172a699eaf51d');
    expect(normalizeSerial('000')).toBe('0');
  });

  it('reads a signing certificate digest with or without colons', () => {
    const hex = 'ab'.repeat(32);
    expect(normalizeCertificateDigest(hex.toUpperCase().match(/../gu)?.join(':') ?? '')).toBe(hex);
    expect(normalizeCertificateDigest('nope')).toBeNull();
  });
});
