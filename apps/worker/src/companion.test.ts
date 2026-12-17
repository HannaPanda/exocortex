import { describe, expect, it, vi } from 'vitest';

import { MockAiProvider } from '@exocortex/ai';

import { AiConnectionRefusedError, WorkspaceKeyUnreadableError } from './ai-key';
import { chooseCompanion, type CompanionProviderFor } from './companion';

/**
 * A companion of a person's chat (issue #406, stage 3): paid like the
 * person's next message, degraded or left out when nobody may pay, and never
 * a reason for anything else to stop.
 */

const own = new MockAiProvider();
const openRouter = new MockAiProvider();
const person = { workspaceId: 'ws', purpose: 'title' as const, userId: 'alice' };

function resolving(
  result: Awaited<ReturnType<CompanionProviderFor>> | Error,
): ReturnType<typeof vi.fn<CompanionProviderFor>> {
  return vi.fn<CompanionProviderFor>(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
}

describe('chooseCompanion', () => {
  it('asks as the person, with the model their next message would use', async () => {
    const providerFor = resolving({
      provider: own,
      key: { apiKey: 'k', usedOwnKey: true },
      openRouter,
    });
    await chooseCompanion({
      providerFor,
      ...person,
      provider: 'synthetic',
      model: 'synthetic/model',
      smallModel: null,
    });
    expect(providerFor).toHaveBeenCalledWith('ws', 'synthetic', 'title', {
      principal: { kind: 'user', userId: 'alice' },
      model: 'synthetic/model',
    });
  });

  it('lets the small summary model answer where somebody may pay for OpenRouter', async () => {
    const choice = await chooseCompanion({
      providerFor: resolving({ provider: own, key: { apiKey: 'k', usedOwnKey: true }, openRouter }),
      ...person,
      provider: 'synthetic',
      model: 'synthetic/model',
      smallModel: 'openai/small',
    });
    expect(choice).toMatchObject({ ok: true, provider: openRouter, model: 'openai/small' });
  });

  it("degrades to the run's own model when no OpenRouter connection of the person's may pay", async () => {
    const choice = await chooseCompanion({
      providerFor: resolving({
        provider: own,
        key: { apiKey: '', usedOwnKey: true },
        primary: {
          id: 'alice-synthetic',
          scope: 'USER',
          provider: 'synthetic',
          ownerUserId: 'alice',
          reason: 'policy',
        },
      }),
      ...person,
      provider: 'synthetic',
      model: 'synthetic/model',
      smallModel: 'openai/small',
    });
    expect(choice).toMatchObject({
      ok: true,
      provider: own,
      model: 'synthetic/model',
      billing: { connectionId: 'alice-synthetic', scope: 'USER', reason: 'policy' },
    });
  });

  it('leaves the companion out when no connection may pay, instead of throwing', async () => {
    expect(
      await chooseCompanion({
        providerFor: resolving(new AiConnectionRefusedError('connection_disabled', 'USER')),
        ...person,
        provider: 'synthetic',
        model: 'synthetic/model',
        smallModel: null,
      }),
    ).toEqual({ ok: false, reason: 'refused' });
    expect(
      await chooseCompanion({
        providerFor: resolving(new WorkspaceKeyUnreadableError('undecryptable')),
        ...person,
        provider: 'openrouter',
        model: 'openai/model',
        smallModel: null,
      }),
    ).toEqual({ ok: false, reason: 'key_unreadable' });
  });

  it("counts a deployment's subscription as the deployment's, whatever key the workspace has", async () => {
    const choice = await chooseCompanion({
      providerFor: resolving({
        provider: own,
        key: { apiKey: 'workspace', usedOwnKey: true },
        openRouter,
        primary: {
          id: 'aic_system_cline',
          scope: 'SYSTEM',
          provider: 'cline',
          ownerUserId: null,
          reason: 'policy',
        },
      }),
      ...person,
      provider: 'cline',
      model: 'cline-pass/model',
      smallModel: null,
    });
    // The connection that served the model is recorded, not the key that was
    // resolved beside it (issue #406, stage 4).
    expect(choice).toMatchObject({
      ok: true,
      billing: { connectionId: 'aic_system_cline', scope: 'SYSTEM', reason: 'policy' },
    });
  });
});
