import { generateKeyPairSync, sign } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  type DecisionChallengeFields,
  hashDecisionChallenge,
  noteDigest,
  renderDecisionChallenge,
  verifyDecisionSignature,
} from './app-decision-challenge';

const fields: DecisionChallengeFields = {
  nonce: 'bm9uY2U',
  userId: 'user1',
  deviceId: 'device1',
  subject: { kind: 'changeset', id: 'cs1' },
  decision: 'apply',
  optionId: null,
  noteSha256: null,
  changeIds: ['c2', 'c1'],
  changesetSha256: 'ab'.repeat(32),
  callSha256: null,
  pages: [
    { documentId: 'pageB', revision: '2026-12-21T10:00:00.000Z' },
    { documentId: 'pageA', revision: null },
  ],
  issuedAt: new Date('2026-12-21T10:00:00.000Z'),
  expiresAt: new Date('2026-12-21T10:02:00.000Z'),
};

describe('renderDecisionChallenge', () => {
  it('writes one field per line in a fixed order, lists sorted', () => {
    expect(renderDecisionChallenge(fields)).toBe(
      [
        'exocortex-app-decision/1',
        'nonce:bm9uY2U',
        'user:user1',
        'device:device1',
        'subject:changeset:cs1',
        'decision:apply',
        'option:-',
        'note-sha256:-',
        'changes:c1,c2',
        `changeset-sha256:${'ab'.repeat(32)}`,
        'pages:pageA@none,pageB@2026-12-21T10:00:00.000Z',
        'issued:2026-12-21T10:00:00.000Z',
        'expires:2026-12-21T10:02:00.000Z',
      ].join('\n'),
    );
  });

  it('is the same text whatever order the lists came in', () => {
    const reordered = {
      ...fields,
      changeIds: ['c1', 'c2'],
      pages: [...fields.pages].reverse(),
    };
    expect(renderDecisionChallenge(reordered)).toBe(renderDecisionChallenge(fields));
  });

  it('refuses a value that would start a second line', () => {
    expect(() => renderDecisionChallenge({ ...fields, optionId: 'yes\ndecision:apply' })).toThrow();
  });

  it('names a note only by its digest', () => {
    const text = renderDecisionChallenge({
      ...fields,
      subject: { kind: 'attention', id: 'a1' },
      decision: 'answer',
      optionId: 'approve',
      noteSha256: noteDigest('Ja, aber nur heute'),
      changeIds: [],
      changesetSha256: null,
    });
    expect(text).not.toContain('heute');
    expect(text).toContain(`note-sha256:${noteDigest('Ja, aber nur heute') ?? ''}`);
  });

  it('names a refused call by its hash, on a line only such a decision has', () => {
    const call = renderDecisionChallenge({ ...fields, callSha256: 'cd'.repeat(32) });
    expect(call.split('\n')).toContain(`call-sha256:${'cd'.repeat(32)}`);
    expect(renderDecisionChallenge(fields)).not.toContain('call-sha256');
  });

  it('hashes with a domain of its own', () => {
    const text = renderDecisionChallenge(fields);
    expect(hashDecisionChallenge(text)).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashDecisionChallenge(text)).not.toBe(hashDecisionChallenge(`${text} `));
  });
});

describe('verifyDecisionSignature', () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const text = renderDecisionChallenge(fields);

  it('accepts the device key’s DER signature over exactly these bytes', () => {
    const signature = sign('sha256', Buffer.from(text, 'utf8'), pair.privateKey);
    expect(verifyDecisionSignature({ publicKeySpki: spki, challenge: text, signature })).toBe(true);
  });

  it('accepts the raw r||s form too', () => {
    const signature = sign('sha256', Buffer.from(text, 'utf8'), {
      key: pair.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    expect(verifyDecisionSignature({ publicKeySpki: spki, challenge: text, signature })).toBe(true);
  });

  it('refuses another text, another key and garbage', () => {
    const signature = sign('sha256', Buffer.from(text, 'utf8'), pair.privateKey);
    expect(verifyDecisionSignature({ publicKeySpki: spki, challenge: `${text}x`, signature })).toBe(
      false,
    );
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(
      verifyDecisionSignature({
        publicKeySpki: other.publicKey.export({ type: 'spki', format: 'der' }),
        challenge: text,
        signature,
      }),
    ).toBe(false);
    expect(
      verifyDecisionSignature({
        publicKeySpki: spki,
        challenge: text,
        signature: Buffer.from('xx'),
      }),
    ).toBe(false);
    expect(
      verifyDecisionSignature({ publicKeySpki: Buffer.from('xx'), challenge: text, signature }),
    ).toBe(false);
  });

  it('refuses a key on another curve', () => {
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const signature = sign('sha256', Buffer.from(text, 'utf8'), p384.privateKey);
    expect(
      verifyDecisionSignature({
        publicKeySpki: p384.publicKey.export({ type: 'spki', format: 'der' }),
        challenge: text,
        signature,
      }),
    ).toBe(false);
  });
});
