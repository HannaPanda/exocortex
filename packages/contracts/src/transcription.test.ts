import { describe, expect, it } from 'vitest';

import {
  type InferenceConnectionCandidate,
  INFERENCE_PURPOSES,
  resolveInferenceConnection,
  transcriptionInferencePolicy,
  USER_CONNECTION_PURPOSES,
  WORKSPACE_CONNECTION_PURPOSES,
} from './inference-connections';
import { settingsSchema } from './settings';
import {
  consentCovers,
  effectiveAudioSeconds,
  TRANSCRIPTION_MAX_BYTES,
  TRANSCRIPTION_MAX_SECONDS,
  transcriptionLimitRefusal,
  transcriptionRouting,
  transcriptionTermsOf,
} from './transcription';

/**
 * Voice messages (issue #211, ADR-136): who may pay, what a consent covers,
 * and the limits. Johanna's decisions of 2026-12-19: the person's own
 * connection first; the workspace's and the deployment's only where the
 * workspace switched voice messages on; a consent names provider, model and
 * retention, and a change to any of them asks again.
 */

function connection(
  overrides: Partial<InferenceConnectionCandidate> & Pick<InferenceConnectionCandidate, 'id'>,
): InferenceConnectionCandidate {
  return {
    scope: 'SYSTEM',
    ownerUserId: null,
    workspaceId: null,
    provider: 'openrouter',
    status: 'ACTIVE',
    purposes: INFERENCE_PURPOSES,
    ...overrides,
  };
}

const system = connection({ id: 'sys' });
const workspace = connection({
  id: 'ws',
  scope: 'WORKSPACE',
  workspaceId: 'workspace-a',
  purposes: WORKSPACE_CONNECTION_PURPOSES,
});
const own = connection({
  id: 'alice-own',
  scope: 'USER',
  ownerUserId: 'alice',
  purposes: USER_CONNECTION_PURPOSES,
});
const alice = { kind: 'user', userId: 'alice' } as const;

function resolve(enabled: boolean, candidates: InferenceConnectionCandidate[]) {
  return resolveInferenceConnection({
    request: {
      principal: alice,
      workspaceId: 'workspace-a',
      purpose: 'transcription',
      provider: 'openrouter',
    },
    candidates,
    policy: transcriptionInferencePolicy(enabled),
  });
}

describe('who pays for a voice message', () => {
  it('reaches the person’s own connection first, switched on or not', () => {
    expect(resolve(false, [system, workspace, own])).toMatchObject({
      ok: true,
      connectionId: 'alice-own',
      billedTo: { scope: 'USER', userId: 'alice' },
    });
    expect(resolve(true, [system, workspace, own])).toMatchObject({ ok: true, scope: 'USER' });
  });

  it('refuses a person without a connection where the workspace did not switch it on', () => {
    // "off" means no call: nothing is chosen, so nothing is fetched or sent.
    expect(resolve(false, [system, workspace])).toMatchObject({
      ok: false,
      code: 'no_connection',
      absentScopes: ['USER'],
    });
  });

  it('lets the workspace and then the deployment pay where it is switched on', () => {
    expect(resolve(true, [system, workspace])).toMatchObject({ ok: true, connectionId: 'ws' });
    expect(resolve(true, [system])).toMatchObject({ ok: true, connectionId: 'sys' });
  });

  it('never moves past an own connection that cannot serve', () => {
    expect(resolve(true, [system, workspace, { ...own, status: 'DISABLED' }])).toMatchObject({
      ok: false,
      code: 'connection_disabled',
      scope: 'USER',
    });
  });

  it('never reaches somebody else’s connection', () => {
    const bob = { ...own, id: 'bob-own', ownerUserId: 'bob' };
    expect(resolve(false, [bob])).toMatchObject({ ok: false, code: 'no_connection' });
  });

  it('is released on the connections people and workspaces create', () => {
    expect(USER_CONNECTION_PURPOSES).toContain('transcription');
    expect(WORKSPACE_CONNECTION_PURPOSES).toContain('transcription');
  });
});

describe('what a consent covers', () => {
  const settings = settingsSchema.parse({});

  it('is off by default, everywhere, and keeps the audio from retention by default', () => {
    expect(settings['ai.transcriptionAllowed']).toBe(false);
    expect(settings['ai.transcriptionEnabled']).toBe(false);
    expect(transcriptionRouting(settings)).toMatchObject({ data_collection: 'deny', zdr: true });
    expect(transcriptionTermsOf(settings)).toEqual({
      provider: 'openrouter',
      model: 'openai/whisper-large-v3-turbo',
      noRetention: true,
    });
  });

  it('covers exactly the terms it names', () => {
    const terms = transcriptionTermsOf(settings);
    expect(consentCovers(terms, terms)).toBe(true);
    expect(consentCovers(null, terms)).toBe(false);
    expect(consentCovers({ ...terms, model: 'openai/whisper-1' }, terms)).toBe(false);
    expect(consentCovers({ ...terms, provider: 'local' }, terms)).toBe(false);
    expect(consentCovers({ ...terms, noRetention: false }, terms)).toBe(false);
  });

  it('asks again when the provider routing stops promising no retention', () => {
    const before = transcriptionTermsOf(settings);
    const loosened = settingsSchema.parse({ 'ai.transcriptionProviderRouting': { zdr: false } });
    expect(transcriptionTermsOf(loosened).noRetention).toBe(false);
    expect(consentCovers(before, transcriptionTermsOf(loosened))).toBe(false);
    const otherModel = settingsSchema.parse({ 'ai.transcriptionModel': 'openai/whisper-1' });
    expect(consentCovers(before, transcriptionTermsOf(otherModel))).toBe(false);
  });

  it('lets the purpose’s routing win over the global one, key by key', () => {
    const global = settingsSchema.parse({
      'ai.providerRouting': { data_collection: 'allow', sort: 'price' },
    });
    expect(transcriptionRouting(global)).toEqual({
      data_collection: 'deny',
      sort: 'price',
      zdr: true,
    });
  });
});

describe('limits', () => {
  it('trusts the container over a declaration', () => {
    expect(effectiveAudioSeconds(12, 3)).toBe(12);
    expect(effectiveAudioSeconds(null, 3)).toBe(3);
    expect(effectiveAudioSeconds(null, null)).toBeNull();
  });

  it('refuses what is too large or too long, and nothing else', () => {
    expect(transcriptionLimitRefusal({ byteSize: TRANSCRIPTION_MAX_BYTES + 1, seconds: 5 })).toBe(
      'too_large',
    );
    expect(
      transcriptionLimitRefusal({ byteSize: 1_000, seconds: TRANSCRIPTION_MAX_SECONDS + 1 }),
    ).toBe('too_long');
    expect(transcriptionLimitRefusal({ byteSize: 1_000, seconds: null })).toBeNull();
    expect(transcriptionLimitRefusal({ byteSize: 1_000, seconds: 60 })).toBeNull();
  });
});
