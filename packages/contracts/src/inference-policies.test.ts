import { describe, expect, it } from 'vitest';

import {
  compareEmbeddingSpaces,
  type EmbeddingSpace,
  embeddingSpaceFingerprint,
} from './embedding-space';
import {
  automationInferencePolicy,
  BACKGROUND_INFERENCE_PURPOSES,
  INFERENCE_POLICIES,
  INFERENCE_PURPOSES,
  type InferenceConnectionCandidate,
  type InferencePurpose,
  planCompanionConnection,
  resolveInferenceConnection,
  sharedInferencePolicy,
  USER_CONNECTION_PURPOSES,
  withoutDeploymentKey,
  WORKSPACE_CONNECTION_PURPOSES,
} from './inference-connections';

/**
 * Stage 3 of issue #406 (ADR-129): every purpose names its scopes, a run's
 * companions follow the run's payer, an automation spends a person's key only
 * in that person's own workspace, and background work never reaches a person.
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
const workspaceA = connection({
  id: 'ws-a',
  scope: 'WORKSPACE',
  workspaceId: 'workspace-a',
  purposes: WORKSPACE_CONNECTION_PURPOSES,
});
const aliceRouter = connection({
  id: 'alice-openrouter',
  scope: 'USER',
  ownerUserId: 'alice',
  purposes: USER_CONNECTION_PURPOSES,
});
const aliceSynthetic = connection({
  id: 'alice-synthetic',
  scope: 'USER',
  ownerUserId: 'alice',
  provider: 'synthetic',
  purposes: USER_CONNECTION_PURPOSES,
});
const bobRouter = connection({
  id: 'bob-openrouter',
  scope: 'USER',
  ownerUserId: 'bob',
  purposes: USER_CONNECTION_PURPOSES,
});
const alice = { kind: 'user', userId: 'alice' } as const;

describe('purpose to scope', () => {
  const asked: InferencePurpose[] = [
    'image',
    'title',
    'icon',
    'search_answer',
    'compaction',
    'fill',
  ];

  it.each(asked)('lets %s reach the person who asked, ahead of the workspace', (purpose) => {
    expect(
      resolveInferenceConnection({
        request: { principal: alice, workspaceId: 'workspace-a', purpose, provider: 'openrouter' },
        candidates: [system, workspaceA, aliceRouter, bobRouter],
      }),
    ).toMatchObject({ ok: true, connectionId: 'alice-openrouter', billedTo: { scope: 'USER' } });
  });

  it.each(asked)('runs %s exactly as before for a person without a connection', (purpose) => {
    expect(
      resolveInferenceConnection({
        request: { principal: alice, workspaceId: 'workspace-a', purpose, provider: 'openrouter' },
        candidates: [system, workspaceA, bobRouter],
      }),
    ).toMatchObject({ ok: true, connectionId: 'ws-a' });
    expect(
      resolveInferenceConnection({
        request: { principal: alice, workspaceId: 'workspace-b', purpose, provider: 'openrouter' },
        candidates: [system, workspaceA, bobRouter],
      }),
    ).toMatchObject({ ok: true, connectionId: 'sys-openrouter' });
  });

  it.each([...BACKGROUND_INFERENCE_PURPOSES])(
    'keeps %s on the deployment, even for a request that names a person with a key',
    (purpose) => {
      expect(INFERENCE_POLICIES[purpose]).toEqual(['SYSTEM']);
      for (const principal of [alice, { kind: 'system' } as const]) {
        expect(
          resolveInferenceConnection({
            request: { principal, workspaceId: 'workspace-a', purpose, provider: 'openrouter' },
            candidates: [system, workspaceA, aliceRouter],
          }),
        ).toMatchObject({
          ok: true,
          connectionId: 'sys-openrouter',
          billedTo: { scope: 'SYSTEM' },
        });
      }
      // A person's own connection named explicitly is refused, never used.
      expect(
        resolveInferenceConnection({
          request: {
            principal: alice,
            workspaceId: 'workspace-a',
            purpose,
            provider: 'openrouter',
            connectionId: 'alice-openrouter',
          },
          candidates: [system, workspaceA, aliceRouter],
        }),
      ).toMatchObject({ ok: false, code: 'scope_not_allowed' });
    },
  );

  it('names every purpose as asked for in person or as background work', () => {
    for (const purpose of INFERENCE_PURPOSES) {
      const background = (BACKGROUND_INFERENCE_PURPOSES as readonly string[]).includes(purpose);
      expect(INFERENCE_POLICIES[purpose].includes('USER')).toBe(!background);
    }
  });

  it('takes the person out of a policy without changing its order', () => {
    expect(sharedInferencePolicy(['USER', 'WORKSPACE', 'SYSTEM'])).toEqual(['WORKSPACE', 'SYSTEM']);
    expect(sharedInferencePolicy(['SYSTEM'])).toEqual(['SYSTEM']);
  });
});

describe('an automation (Johanna, 2026-12-17)', () => {
  it("pays with the owner's own connection in the owner's personal workspace", () => {
    const scope = automationInferencePolicy({ ownerUserId: 'alice', memberUserIds: ['alice'] });
    expect(scope.principal).toEqual(alice);
    expect(
      resolveInferenceConnection({
        request: {
          principal: scope.principal,
          workspaceId: 'workspace-a',
          purpose: 'automation',
          provider: 'openrouter',
        },
        candidates: [system, workspaceA, aliceRouter],
        policy: scope.policy,
      }),
    ).toMatchObject({ ok: true, connectionId: 'alice-openrouter' });
  });

  it("falls to the workspace's and then the deployment's when the owner has none", () => {
    const scope = automationInferencePolicy({ ownerUserId: 'alice', memberUserIds: ['alice'] });
    expect(
      resolveInferenceConnection({
        request: {
          principal: scope.principal,
          workspaceId: 'workspace-a',
          purpose: 'automation',
          provider: 'openrouter',
        },
        candidates: [system, workspaceA],
        policy: scope.policy,
      }),
    ).toMatchObject({ ok: true, connectionId: 'ws-a' });
  });

  it("never spends the owner's personal key in a workspace somebody else is a member of", () => {
    const scope = automationInferencePolicy({
      ownerUserId: 'alice',
      memberUserIds: ['alice', 'bob'],
    });
    expect(scope.principal).toEqual({ kind: 'system' });
    expect(scope.policy).toEqual(['WORKSPACE', 'SYSTEM']);
    expect(
      resolveInferenceConnection({
        request: {
          principal: scope.principal,
          workspaceId: 'workspace-a',
          purpose: 'automation',
          provider: 'openrouter',
        },
        candidates: [system, workspaceA, aliceRouter],
        policy: scope.policy,
      }),
    ).toMatchObject({ ok: true, connectionId: 'ws-a' });
    expect(
      resolveInferenceConnection({
        request: {
          principal: scope.principal,
          workspaceId: 'workspace-b',
          purpose: 'automation',
          provider: 'openrouter',
        },
        candidates: [system, workspaceA, aliceRouter],
        policy: scope.policy,
      }),
    ).toMatchObject({ ok: true, connectionId: 'sys-openrouter' });
    // Not even by naming it: the owner's connection is out of reach.
    expect(
      resolveInferenceConnection({
        request: {
          principal: scope.principal,
          workspaceId: 'workspace-a',
          purpose: 'automation',
          provider: 'openrouter',
          connectionId: 'alice-openrouter',
        },
        candidates: [system, workspaceA, aliceRouter],
        policy: scope.policy,
      }),
    ).toMatchObject({ ok: false, code: 'connection_not_found' });
  });

  it('treats a workspace whose only member is somebody else as shared', () => {
    expect(
      automationInferencePolicy({ ownerUserId: 'alice', memberUserIds: ['bob'] }).principal,
    ).toEqual({ kind: 'system' });
    expect(
      automationInferencePolicy({ ownerUserId: 'alice', memberUserIds: [] }).principal,
    ).toEqual({ kind: 'system' });
  });
});

describe("a run's companions follow the run's payer", () => {
  const route = ['alice-synthetic', 'alice-openrouter'];
  const candidates = [aliceSynthetic, aliceRouter, bobRouter, workspaceA, system];
  const openRouterOnly = (candidate: InferenceConnectionCandidate) =>
    candidate.provider === 'openrouter';

  it('uses the run’s own connection when it can do the job', () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'title',
        anchor: aliceSynthetic,
        route,
        candidates,
        serves: () => true,
      }),
    ).toEqual({ kind: 'connection', connection: aliceSynthetic });
  });

  it('takes the next connection in the person’s order when the run’s cannot', () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route,
        candidates,
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'connection', connection: aliceRouter });
  });

  it('leaves the companion out rather than reaching a workspace or the deployment', () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route: ['alice-synthetic'],
        candidates: [aliceSynthetic, workspaceA, system, bobRouter],
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'skip' });
  });

  it("never takes another person's connection, whatever the order says", () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route: ['alice-synthetic', 'bob-openrouter'],
        candidates,
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'skip' });
  });

  it('skips a switched-off connection and one not released for the purpose', () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route,
        candidates: [aliceSynthetic, { ...aliceRouter, status: 'DISABLED' }],
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'skip' });
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'title',
        anchor: aliceSynthetic,
        route,
        candidates: [
          { ...aliceSynthetic, purposes: ['chat'] },
          { ...aliceRouter, purposes: ['chat'] },
        ],
        serves: () => true,
      }),
    ).toEqual({ kind: 'skip' });
  });

  it('uses the one connection that can when the person set no order, never one of two', () => {
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route: [],
        candidates,
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'connection', connection: aliceRouter });
    const second = { ...aliceRouter, id: 'alice-openrouter-2' };
    expect(
      planCompanionConnection({
        principal: alice,
        purpose: 'chat',
        anchor: aliceSynthetic,
        route: [],
        candidates: [...candidates, second],
        serves: openRouterOnly,
      }),
    ).toEqual({ kind: 'skip' });
  });

  it('sends the companions of a run a workspace or the deployment pays to the same payer', () => {
    for (const anchor of [workspaceA, system]) {
      expect(
        planCompanionConnection({
          principal: alice,
          purpose: 'chat',
          anchor,
          route,
          candidates,
          serves: openRouterOnly,
        }),
      ).toEqual({ kind: 'shared' });
    }
  });

  it('gives nothing to a principal that is not the run’s owner', () => {
    expect(
      planCompanionConnection({
        principal: { kind: 'user', userId: 'bob' },
        purpose: 'chat',
        anchor: aliceSynthetic,
        route,
        candidates,
        serves: () => true,
      }),
    ).toEqual({ kind: 'skip' });
    expect(
      planCompanionConnection({
        principal: { kind: 'system' },
        purpose: 'chat',
        anchor: aliceSynthetic,
        route,
        candidates,
        serves: () => true,
      }),
    ).toEqual({ kind: 'skip' });
  });
});

describe('the embedding space of an index', () => {
  const indexed: EmbeddingSpace = {
    model: 'openai/text-embedding-3-small',
    dimensions: 1536,
    normalization: 'unit',
  };

  it('names a space by model, dimension and normalisation', () => {
    expect(embeddingSpaceFingerprint(indexed)).toBe('openai/text-embedding-3-small|1536|unit');
    expect(embeddingSpaceFingerprint({ ...indexed, dimensions: 768 })).not.toBe(
      embeddingSpaceFingerprint(indexed),
    );
  });

  it('accepts the same space and an index that holds nothing yet', () => {
    expect(compareEmbeddingSpaces(indexed, { ...indexed })).toEqual({ compatible: true });
    expect(compareEmbeddingSpaces(null, indexed)).toEqual({ compatible: true });
  });

  it('refuses another dimension or normalisation under the same model', () => {
    expect(compareEmbeddingSpaces(indexed, { ...indexed, dimensions: 3072 })).toEqual({
      compatible: false,
      reason: 'dimensions',
    });
    expect(compareEmbeddingSpaces(indexed, { ...indexed, normalization: 'none' })).toEqual({
      compatible: false,
      reason: 'normalization',
    });
  });

  it('treats another model as another index, never as the same one', () => {
    expect(
      compareEmbeddingSpaces(indexed, { ...indexed, model: 'google/gemini-embedding-001' }),
    ).toEqual({ compatible: true });
  });
});

/** Issue #418 (ADR-156): with the switch off the deployment pays for nothing. */
describe('where the deployment’s key may not pay', () => {
  const alicesCall = { principal: alice, workspaceId: 'workspace-a', provider: 'openrouter' };
  const everybody = [system, workspaceA, aliceRouter, bobRouter];
  const isBackground = (purpose: InferencePurpose): boolean =>
    (BACKGROUND_INFERENCE_PURPOSES as readonly string[]).includes(purpose);

  it.each([...INFERENCE_PURPOSES])('sends no %s call over the deployment', (purpose) => {
    // Every set of connections somebody could have, and every policy a caller
    // could name for itself.
    for (const candidates of [[system], [system, workspaceA], [system, aliceRouter], everybody]) {
      for (const policy of [undefined, ['SYSTEM'], ['USER', 'WORKSPACE', 'SYSTEM']] as const) {
        for (const principal of [alice, { kind: 'system' }, { kind: 'unattributed' }] as const) {
          const resolution = resolveInferenceConnection({
            request: { ...alicesCall, principal, purpose },
            candidates,
            policy,
            deploymentKeyAllowed: false,
          });
          expect(resolution.ok && resolution.scope === 'SYSTEM').toBe(false);
        }
      }
    }
    expect(
      resolveInferenceConnection({
        request: { ...alicesCall, purpose, connectionId: 'sys-openrouter' },
        candidates: everybody,
        deploymentKeyAllowed: false,
      }).ok,
    ).toBe(false);
  });

  it.each([...INFERENCE_PURPOSES])('says for %s that a key of one’s own is missing', (purpose) => {
    expect(
      resolveInferenceConnection({
        request: { ...alicesCall, purpose },
        candidates: [system, bobRouter],
        deploymentKeyAllowed: false,
      }),
    ).toMatchObject({ ok: false, code: 'deployment_key_not_allowed' });
  });

  it.each([...BACKGROUND_INFERENCE_PURPOSES])(
    'pays %s with the workspace’s key, never with a person’s',
    (purpose) => {
      const request = { ...alicesCall, purpose };
      expect(
        resolveInferenceConnection({ request, candidates: everybody, deploymentKeyAllowed: false }),
      ).toMatchObject({ ok: true, connectionId: 'ws-a' });
      expect(
        resolveInferenceConnection({
          request,
          candidates: [system, aliceRouter],
          deploymentKeyAllowed: false,
        }),
      ).toMatchObject({ ok: false, code: 'deployment_key_not_allowed' });
    },
  );

  it('keeps the order of what a person or a workspace could already pay for', () => {
    for (const purpose of INFERENCE_PURPOSES.filter((entry) => !isBackground(entry))) {
      expect(withoutDeploymentKey(INFERENCE_POLICIES[purpose])).toEqual(
        INFERENCE_POLICIES[purpose].filter((scope) => scope !== 'SYSTEM'),
      );
    }
    expect(withoutDeploymentKey(['SYSTEM'])).toEqual(['WORKSPACE']);
    expect(withoutDeploymentKey([])).toEqual([]);
  });

  it('keeps the reason a connection of one’s own has for not serving', () => {
    expect(
      resolveInferenceConnection({
        request: { ...alicesCall, purpose: 'chat' },
        candidates: [system, { ...aliceRouter, status: 'DISABLED' }],
        deploymentKeyAllowed: false,
      }),
    ).toMatchObject({ ok: false, code: 'connection_disabled' });
  });

  it('changes nothing while the key is allowed', () => {
    for (const purpose of INFERENCE_PURPOSES) {
      const input = { request: { ...alicesCall, purpose }, candidates: everybody };
      expect(resolveInferenceConnection({ ...input, deploymentKeyAllowed: true })).toEqual(
        resolveInferenceConnection(input),
      );
    }
  });
});
