import { describe, expect, it } from 'vitest';

import { AI_MODEL_PROVIDERS } from './ai-models';
import {
  AI_CONNECTION_PROVIDERS,
  aiConnectionSecretPurpose,
  INFERENCE_POLICIES,
  INFERENCE_PURPOSES,
  type InferenceConnectionCandidate,
  type InferenceResolutionRequest,
  resolveInferenceConnection,
  SYSTEM_CREDENTIAL_REFS,
  WORKSPACE_CONNECTION_PURPOSES,
} from './inference-connections';

/**
 * The resolver of issue #406 (ADR-129): who pays for a call, and with whose
 * credential. Every case here is a rule the ADR states.
 */

const ALL = INFERENCE_PURPOSES;

function connection(
  overrides: Partial<InferenceConnectionCandidate> & Pick<InferenceConnectionCandidate, 'id'>,
): InferenceConnectionCandidate {
  return {
    scope: 'SYSTEM',
    ownerUserId: null,
    workspaceId: null,
    provider: 'openrouter',
    status: 'ACTIVE',
    purposes: ALL,
    ...overrides,
  };
}

const system = connection({ id: 'sys-openrouter' });
const systemCline = connection({ id: 'sys-cline', provider: 'cline' });
const workspaceA = connection({
  id: 'ws-a',
  scope: 'WORKSPACE',
  workspaceId: 'workspace-a',
  purposes: WORKSPACE_CONNECTION_PURPOSES,
});
const aliceOwn = connection({ id: 'user-alice', scope: 'USER', ownerUserId: 'alice' });
const bobOwn = connection({ id: 'user-bob', scope: 'USER', ownerUserId: 'bob' });

function request(overrides: Partial<InferenceResolutionRequest> = {}): InferenceResolutionRequest {
  return {
    principal: { kind: 'unattributed' },
    workspaceId: 'workspace-a',
    purpose: 'chat',
    provider: 'openrouter',
    ...overrides,
  };
}

describe('the lists stay in step', () => {
  it('names every registry provider but the offline mock', () => {
    expect([...AI_CONNECTION_PROVIDERS].toSorted()).toEqual(
      AI_MODEL_PROVIDERS.filter((provider) => provider !== 'mock').toSorted(),
    );
    for (const provider of AI_CONNECTION_PROVIDERS) {
      expect(SYSTEM_CREDENTIAL_REFS[provider]).toMatch(/^[A-Z][A-Z0-9_]*_API_KEY$/);
    }
  });

  it('gives every purpose a policy, and no purpose a person’s connection yet (stage 1)', () => {
    for (const purpose of INFERENCE_PURPOSES) {
      expect(INFERENCE_POLICIES[purpose].length).toBeGreaterThan(0);
      expect(INFERENCE_POLICIES[purpose]).not.toContain('USER');
    }
  });

  it('releases a workspace connection for exactly the purposes whose policy reaches a workspace', () => {
    expect(WORKSPACE_CONNECTION_PURPOSES).toEqual([
      'chat',
      'image',
      'title',
      'icon',
      'search_answer',
      'compaction',
      'fill',
    ]);
  });
});

describe("today's behaviour, written as rules", () => {
  it("uses the workspace's connection when it has one", () => {
    const resolution = resolveInferenceConnection({
      request: request(),
      candidates: [system, workspaceA],
    });
    expect(resolution).toMatchObject({
      ok: true,
      connectionId: 'ws-a',
      scope: 'WORKSPACE',
      billedTo: { scope: 'WORKSPACE', workspaceId: 'workspace-a' },
      reason: 'policy',
      absentScopes: [],
    });
  });

  it("uses the deployment's connection when the workspace has none, and says so", () => {
    const resolution = resolveInferenceConnection({
      request: request({ workspaceId: 'workspace-b' }),
      candidates: [system, workspaceA],
    });
    expect(resolution).toMatchObject({
      ok: true,
      connectionId: 'sys-openrouter',
      billedTo: { scope: 'SYSTEM' },
      absentScopes: ['WORKSPACE'],
    });
  });

  it("keeps deployment-only purposes on the deployment's connection even where a workspace has one", () => {
    for (const purpose of ['embedding', 'decision', 'memory', 'overview'] as const) {
      expect(
        resolveInferenceConnection({
          request: request({ purpose }),
          candidates: [system, workspaceA],
        }),
      ).toMatchObject({ ok: true, connectionId: 'sys-openrouter' });
    }
  });

  it("sends a subscription model to the deployment's connection for that provider", () => {
    expect(
      resolveInferenceConnection({
        request: request({ provider: 'cline' }),
        candidates: [system, systemCline, workspaceA],
      }),
    ).toMatchObject({ ok: true, connectionId: 'sys-cline', provider: 'cline' });
  });

  it('refuses when no scope has a connection for the provider', () => {
    expect(
      resolveInferenceConnection({ request: request({ provider: 'cline' }), candidates: [system] }),
    ).toMatchObject({ ok: false, code: 'no_connection', absentScopes: ['WORKSPACE', 'SYSTEM'] });
  });
});

describe('a person’s connection is theirs alone', () => {
  const personal = ['USER'] as const;

  it("never chooses another person's connection by policy", () => {
    const resolution = resolveInferenceConnection({
      request: request({ principal: { kind: 'user', userId: 'bob' } }),
      candidates: [aliceOwn],
      policy: personal,
    });
    expect(resolution).toMatchObject({ ok: false, code: 'no_connection' });
  });

  it("chooses the person's own connection when the policy asks for it", () => {
    expect(
      resolveInferenceConnection({
        request: request({ principal: { kind: 'user', userId: 'alice' } }),
        candidates: [aliceOwn, bobOwn],
        policy: personal,
      }),
    ).toMatchObject({
      ok: true,
      connectionId: 'user-alice',
      billedTo: { scope: 'USER', userId: 'alice' },
    });
  });

  it("answers a foreign connection id exactly like a missing one, whatever the caller's role", () => {
    // The resolver takes no role at all: an administrator or the workspace's
    // owner is a principal like any other, so there is nothing to escalate.
    const foreign = resolveInferenceConnection({
      request: request({
        principal: { kind: 'user', userId: 'admin' },
        connectionId: 'user-alice',
      }),
      candidates: [aliceOwn, system],
      policy: ['USER', 'WORKSPACE', 'SYSTEM'],
    });
    const missing = resolveInferenceConnection({
      request: request({ principal: { kind: 'user', userId: 'admin' }, connectionId: 'nope' }),
      candidates: [aliceOwn, system],
      policy: ['USER', 'WORKSPACE', 'SYSTEM'],
    });
    expect(foreign).toEqual(missing);
    expect(foreign).toMatchObject({ ok: false, code: 'connection_not_found', connectionId: null });
  });

  it('does not reach a personal connection through a system or unattributed principal', () => {
    for (const principal of [{ kind: 'system' }, { kind: 'unattributed' }] as const) {
      expect(
        resolveInferenceConnection({
          request: request({ principal, connectionId: 'user-alice' }),
          candidates: [aliceOwn],
          policy: personal,
        }),
      ).toMatchObject({ ok: false, code: 'connection_not_found' });
      expect(
        resolveInferenceConnection({
          request: request({ principal }),
          candidates: [aliceOwn, system],
          policy: ['USER', 'SYSTEM'],
        }),
      ).toMatchObject({ ok: false, code: 'principal_required', scope: 'USER' });
    }
  });

  it('does not let a row that names both an owner and a workspace count as either', () => {
    const malformed = connection({
      id: 'malformed',
      scope: 'USER',
      ownerUserId: 'alice',
      workspaceId: 'workspace-a',
    });
    expect(
      resolveInferenceConnection({
        request: request({ principal: { kind: 'user', userId: 'alice' } }),
        candidates: [malformed],
        policy: ['USER', 'WORKSPACE'],
      }),
    ).toMatchObject({ ok: false, code: 'no_connection' });
  });

  it("does not reach another workspace's connection", () => {
    expect(
      resolveInferenceConnection({
        request: request({ workspaceId: 'workspace-b', connectionId: 'ws-a' }),
        candidates: [workspaceA, system],
      }),
    ).toMatchObject({ ok: false, code: 'connection_not_found' });
  });
});

describe('no silent fallback', () => {
  it.each([
    ['DISABLED', 'connection_disabled'],
    ['REVOKED', 'connection_revoked'],
  ] as const)(
    "refuses a %s workspace connection instead of using the deployment's",
    (status, code) => {
      expect(
        resolveInferenceConnection({
          request: request(),
          candidates: [system, { ...workspaceA, status }],
        }),
      ).toMatchObject({ ok: false, code, scope: 'WORKSPACE', connectionId: 'ws-a' });
    },
  );

  it('refuses a connection not released for the purpose instead of moving on', () => {
    expect(
      resolveInferenceConnection({
        request: request({ purpose: 'image' }),
        candidates: [system, { ...workspaceA, purposes: ['chat'] }],
      }),
    ).toMatchObject({ ok: false, code: 'purpose_not_allowed', scope: 'WORKSPACE' });
  });

  it('refuses a revoked personal connection instead of reaching for the workspace or deployment', () => {
    expect(
      resolveInferenceConnection({
        request: request({ principal: { kind: 'user', userId: 'alice' } }),
        candidates: [{ ...aliceOwn, status: 'REVOKED' }, workspaceA, system],
        policy: ['USER', 'WORKSPACE', 'SYSTEM'],
      }),
    ).toMatchObject({ ok: false, code: 'connection_revoked', scope: 'USER' });
  });

  it('refuses a named connection that cannot serve, and never replaces it', () => {
    expect(
      resolveInferenceConnection({
        request: request({ connectionId: 'ws-a' }),
        candidates: [system, { ...workspaceA, status: 'DISABLED' }],
      }),
    ).toMatchObject({ ok: false, code: 'connection_disabled', connectionId: 'ws-a' });
  });

  it("refuses a named connection whose scope the purpose's policy does not allow", () => {
    expect(
      resolveInferenceConnection({
        request: request({ purpose: 'embedding', connectionId: 'ws-a' }),
        candidates: [system, workspaceA],
      }),
    ).toMatchObject({ ok: false, code: 'scope_not_allowed', scope: 'WORKSPACE' });
  });

  it('refuses two usable connections in one scope rather than picking one', () => {
    const second = { ...aliceOwn, id: 'user-alice-2' };
    expect(
      resolveInferenceConnection({
        request: request({ principal: { kind: 'user', userId: 'alice' } }),
        candidates: [aliceOwn, second],
        policy: ['USER'],
      }),
    ).toMatchObject({ ok: false, code: 'connection_ambiguous', scope: 'USER' });
    expect(
      resolveInferenceConnection({
        request: request({
          principal: { kind: 'user', userId: 'alice' },
          connectionId: 'user-alice-2',
        }),
        candidates: [aliceOwn, second],
        policy: ['USER'],
      }),
    ).toMatchObject({ ok: true, connectionId: 'user-alice-2', reason: 'explicit' });
  });

  it('refuses a workspace purpose that names no workspace', () => {
    expect(
      resolveInferenceConnection({ request: request({ workspaceId: null }), candidates: [system] }),
    ).toMatchObject({ ok: false, code: 'workspace_required' });
  });
});

describe('determinism', () => {
  it('answers the same whatever order the candidates come in', () => {
    const candidates = [
      system,
      systemCline,
      workspaceA,
      aliceOwn,
      bobOwn,
      { ...workspaceA, id: 'ws-a-disabled', status: 'DISABLED' as const },
    ];
    const permutations = [
      candidates,
      candidates.toReversed(),
      [...candidates.slice(3), ...candidates.slice(0, 3)],
    ];
    for (const purpose of INFERENCE_PURPOSES) {
      const answers = permutations.map((list) =>
        resolveInferenceConnection({ request: request({ purpose }), candidates: list }),
      );
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
    }
  });
});

describe('the secret binding', () => {
  it('binds a secret to scope, owner and provider', () => {
    const alice = aiConnectionSecretPurpose({
      scope: 'USER',
      ownerUserId: 'alice',
      workspaceId: null,
      provider: 'openrouter',
    });
    expect(alice).not.toBe(
      aiConnectionSecretPurpose({
        scope: 'USER',
        ownerUserId: 'bob',
        workspaceId: null,
        provider: 'openrouter',
      }),
    );
    expect(alice).not.toBe(
      aiConnectionSecretPurpose({
        scope: 'USER',
        ownerUserId: 'alice',
        workspaceId: null,
        provider: 'cline',
      }),
    );
    expect(alice).not.toBe(
      aiConnectionSecretPurpose({
        scope: 'WORKSPACE',
        ownerUserId: null,
        workspaceId: 'alice',
        provider: 'openrouter',
      }),
    );
  });
});
