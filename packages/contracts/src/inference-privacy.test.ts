import { describe, expect, it } from 'vitest';

import {
  AI_PROVIDER_DATA_PROCESSING,
  PROVIDER_ALLOW_SETTINGS,
  providerAllowlistOf,
  setAiPrivacyRequestSchema,
  workspaceProviderAllowlist,
} from './ai-privacy';
import {
  AI_CONNECTION_PROVIDERS,
  INFERENCE_PURPOSES,
  INFERENCE_REFUSAL_CODES,
  INFERENCE_ROUTING_REASONS,
  type InferenceConnectionCandidate,
  OPEN_PROVIDER_ALLOWLIST,
  planCompanionConnection,
  planPersonalFallbacks,
  providerRefusedBy,
  resolveInferenceConnection,
  SYSTEM_CONNECTION_IDS,
} from './inference-connections';
import { resolveSettings } from './settings';

/**
 * Stage 4 of issue #406 (ADR-129): which providers may see a call's content.
 * A person's list and a workspace's list hold together; a provider either
 * refuses stops the call, and nothing moves it to another provider.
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

const system = connection({ id: 'sys-openrouter' });
const aliceOpenRouter = connection({ id: 'alice-or', scope: 'USER', ownerUserId: 'alice' });
const aliceSynthetic = connection({
  id: 'alice-syn',
  scope: 'USER',
  ownerUserId: 'alice',
  provider: 'synthetic',
});
const alice = { kind: 'user' as const, userId: 'alice' };

describe('the lists of allowed providers', () => {
  it('allow everything when nothing is set, as before', () => {
    expect(providerRefusedBy(OPEN_PROVIDER_ALLOWLIST, 'openrouter')).toBeNull();
    expect(providerRefusedBy(undefined, 'synthetic')).toBeNull();
    expect(providerAllowlistOf({ person: [], workspace: null })).toEqual(OPEN_PROVIDER_ALLOWLIST);
  });

  it('refuse a provider either list leaves out, and name which list did', () => {
    expect(providerRefusedBy({ person: ['synthetic'], workspace: null }, 'openrouter')).toBe(
      'person',
    );
    expect(providerRefusedBy({ person: null, workspace: ['openrouter'] }, 'synthetic')).toBe(
      'workspace',
    );
    // Cumulative: allowed by the person and refused by the workspace is refused.
    expect(
      providerRefusedBy(
        { person: ['openrouter', 'synthetic'], workspace: ['openrouter'] },
        'synthetic',
      ),
    ).toBe('workspace');
  });

  it("read the workspace's list off its switches, null when every switch is on", () => {
    const defaults = resolveSettings({ rows: [] }).settings;
    expect(workspaceProviderAllowlist(defaults)).toBeNull();
    const off = resolveSettings({
      rows: [],
      workspaceRows: [{ key: PROVIDER_ALLOW_SETTINGS.cline, value: false }],
    }).settings;
    expect(workspaceProviderAllowlist(off)).toEqual(['openrouter', 'synthetic', 'elevenlabs']);
  });

  it('never let a workspace allow what the deployment switched off (ADR-023)', () => {
    const { settings } = resolveSettings({
      rows: [{ key: PROVIDER_ALLOW_SETTINGS.openrouter, value: false }],
      workspaceRows: [{ key: PROVIDER_ALLOW_SETTINGS.openrouter, value: true }],
    });
    expect(workspaceProviderAllowlist(settings)).toEqual(['cline', 'synthetic', 'elevenlabs']);
  });

  it('have a switch for every connection provider', () => {
    expect(Object.keys(PROVIDER_ALLOW_SETTINGS).toSorted()).toEqual(
      [...AI_CONNECTION_PROVIDERS].toSorted(),
    );
  });
});

describe('the resolver asks both lists on every call', () => {
  it('refuses a person who does not allow the provider, before any connection is chosen', () => {
    const resolution = resolveInferenceConnection({
      request: { principal: alice, workspaceId: 'ws', purpose: 'chat', provider: 'openrouter' },
      candidates: [aliceOpenRouter, system],
      allowlist: { person: ['synthetic'], workspace: null },
    });
    expect(resolution).toMatchObject({
      ok: false,
      code: 'provider_not_allowed_person',
      connectionId: null,
    });
  });

  it("refuses a workspace's content to a provider the workspace does not allow, even on the deployment's key", () => {
    const resolution = resolveInferenceConnection({
      request: {
        principal: { kind: 'system' },
        workspaceId: 'ws',
        purpose: 'embedding',
        provider: 'openrouter',
      },
      candidates: [system],
      allowlist: { person: null, workspace: ['synthetic'] },
    });
    expect(resolution).toMatchObject({ ok: false, code: 'provider_not_allowed_workspace' });
  });

  it('refuses an explicitly named connection too: naming one is no way around the list', () => {
    const resolution = resolveInferenceConnection({
      request: {
        principal: alice,
        workspaceId: 'ws',
        purpose: 'chat',
        provider: 'openrouter',
        connectionId: 'alice-or',
      },
      candidates: [aliceOpenRouter],
      allowlist: { person: ['synthetic'], workspace: null },
    });
    expect(resolution).toMatchObject({ ok: false, code: 'provider_not_allowed_person' });
  });

  it('keeps choosing exactly as before for an allowed provider', () => {
    const resolution = resolveInferenceConnection({
      request: { principal: alice, workspaceId: 'ws', purpose: 'chat', provider: 'openrouter' },
      candidates: [aliceOpenRouter, system],
      allowlist: { person: ['openrouter'], workspace: ['openrouter', 'synthetic'] },
    });
    expect(resolution).toMatchObject({ ok: true, connectionId: 'alice-or', scope: 'USER' });
  });
});

describe('a refused provider is never stepped onto', () => {
  it("skips a person's fallback on a provider the lists refuse, and says so", () => {
    const plan = planPersonalFallbacks({
      principal: alice,
      purpose: 'chat',
      primary: aliceSynthetic,
      route: ['alice-syn', 'alice-or'],
      candidates: [aliceSynthetic, aliceOpenRouter],
      allowlist: { person: null, workspace: ['synthetic'] },
    });
    expect(plan.fallbacks).toEqual([]);
    expect(plan.skipped).toEqual([{ connectionId: 'alice-or', reason: 'provider_not_allowed' }]);
  });

  it('leaves a companion out rather than paying it on a refused provider', () => {
    const plan = planCompanionConnection({
      principal: alice,
      purpose: 'chat',
      anchor: aliceSynthetic,
      route: ['alice-syn', 'alice-or'],
      candidates: [aliceSynthetic, aliceOpenRouter],
      serves: (candidate) => candidate.provider === 'openrouter',
      allowlist: { person: ['synthetic'], workspace: null },
    });
    expect(plan).toEqual({ kind: 'skip' });
  });
});

describe('the wire and the records', () => {
  it('refuses an empty personal list, which would read as every provider', () => {
    expect(setAiPrivacyRequestSchema.safeParse({ allowedProviders: [] }).success).toBe(false);
    expect(setAiPrivacyRequestSchema.safeParse({ allowedProviders: null }).success).toBe(true);
    expect(
      setAiPrivacyRequestSchema.safeParse({ allowedProviders: ['openrouter', 'openrouter'] })
        .success,
    ).toBe(false);
    expect(setAiPrivacyRequestSchema.safeParse({ allowedProviders: ['elsewhere'] }).success).toBe(
      false,
    );
  });

  it('describes Synthetic as read on 2026-12-16 and invents nothing for the others', () => {
    expect(AI_PROVIDER_DATA_PROCESSING.synthetic).toEqual({
      processingCountry: 'US',
      promptRetention: 'deleted_after_request',
      training: 'no',
      readOn: '2026-12-16',
    });
    expect(AI_PROVIDER_DATA_PROCESSING.cline.readOn).toBeNull();
    expect(AI_PROVIDER_DATA_PROCESSING.openrouter.processingCountry).toBeNull();
  });

  it('has a refusal code for each list, and the routing reasons the database allows', () => {
    expect(INFERENCE_REFUSAL_CODES).toContain('provider_not_allowed_person');
    expect(INFERENCE_REFUSAL_CODES).toContain('provider_not_allowed_workspace');
    expect(INFERENCE_ROUTING_REASONS).toEqual([
      'policy',
      'explicit',
      'personal_fallback',
      'subscription_fallback',
    ]);
    expect(SYSTEM_CONNECTION_IDS.openrouter).toBe('aic_system_openrouter');
  });
});
