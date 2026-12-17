import { describe, expect, it } from 'vitest';

import { type RunExecutionInput } from './execution-types';
import { explainProviderRefusal, ownKeyPays, RunPayer } from './provider-refusal';

describe('ownKeyPays', () => {
  it('lets the workspace key pay only for what OpenRouter serves', () => {
    expect(ownKeyPays('openrouter', true)).toBe(true);
    // A subscription run resolves the workspace key for its fallback, and
    // still the plan pays for it: this was recorded as the workspace's.
    expect(ownKeyPays('cline', true)).toBe(false);
    expect(ownKeyPays('openrouter', false)).toBe(false);
  });
});

describe('RunPayer', () => {
  function payer(provider: string, fallbackScope: 'WORKSPACE' | 'SYSTEM' = 'WORKSPACE') {
    const updates: unknown[] = [];
    const recorded: unknown[] = [];
    const prisma = {
      aiRun: {
        update: (args: unknown) => {
          updates.push(args);
          return Promise.resolve({});
        },
      },
    } as unknown as RunExecutionInput['prisma'];
    const logger = { warn: () => undefined } as unknown as RunExecutionInput['logger'];
    const timeline = {
      record: (event: unknown) => recorded.push(event),
    } as unknown as RunExecutionInput['timeline'];
    const run = { id: 'run-1', provider } as RunExecutionInput['run'];
    return {
      updates,
      recorded,
      payer: new RunPayer({
        prisma,
        run,
        logger,
        timeline,
        workspaceKey: true,
        subscriptionFallback: {
          connectionId: 'aic_workspace',
          scope: fallbackScope,
          reason: 'policy',
        },
      }),
    };
  }

  it('moves a subscription run to its OpenRouter payer once, when a turn falls back', async () => {
    const { payer: cline, updates, recorded } = payer('cline');
    expect(cline.paid).toBe(false);

    await cline.note('cline');
    expect(updates).toHaveLength(0);

    await cline.note('openrouter');
    await cline.note('openrouter');
    expect(cline.paid).toBe(true);
    expect(updates).toEqual([
      {
        where: { id: 'run-1' },
        data: {
          connectionId: 'aic_workspace',
          billingScope: 'WORKSPACE',
          routingReason: 'subscription_fallback',
        },
      },
    ]);
    expect(recorded).toEqual([
      {
        kind: 'connection',
        data: expect.objectContaining({
          step: 'fallback',
          reason: 'subscription_fallback',
          connectionId: 'aic_workspace',
          fromProvider: 'cline',
        }),
      },
    ]);
  });

  it("says the deployment paid when the fallback's payer is the deployment", async () => {
    const { payer: cline } = payer('cline', 'SYSTEM');
    await cline.note('openrouter');
    expect(cline.paid).toBe(false);
  });

  it('writes nothing for an OpenRouter run, which markRunning already recorded', async () => {
    const { payer: openRouter, updates } = payer('openrouter');
    await openRouter.note('openrouter');
    expect(openRouter.paid).toBe(true);
    expect(updates).toHaveLength(0);
  });
});

describe('explainProviderRefusal', () => {
  const model = 'deepseek/deepseek-v4.1-flash';
  function turn(provider: string, workspaceKey: boolean) {
    return { run: { provider, model } as RunExecutionInput['run'], workspaceKey };
  }
  const own = turn('openrouter', true);

  it('names the account when the provider said its settings refused the model', () => {
    const failure = explainProviderRefusal(
      {
        code: 'ai_no_eligible_provider',
        message:
          'OpenRouter responded with 404: 0 endpoints out of 37 requested are available matching your guardrail restrictions and data policy.',
      },
      own,
      'openrouter',
    );
    expect(failure.diagnosis).toEqual({
      key: 'noEligibleProvider',
      args: { cause: 'account', model, ownKey: true },
    });
  });

  it('does not guess the account when the provider named no reason', () => {
    const failure = explainProviderRefusal(
      { code: 'ai_no_eligible_provider', message: 'OpenRouter responded with 404' },
      own,
      'openrouter',
    );
    expect(failure.diagnosis?.args).toMatchObject({ cause: 'unknown' });
  });

  it('leaves every other failure, and one already explained, as it was', () => {
    const outage = { code: 'ai_provider_unavailable', message: 'guardrail' };
    expect(explainProviderRefusal(outage, own, 'openrouter')).toBe(outage);

    const explained = {
      code: 'ai_no_eligible_provider',
      message: 'too large',
      diagnosis: {
        key: 'noEligibleProvider' as const,
        args: { cause: 'size' as const, model: 'm', ownKey: false },
      },
    };
    expect(explainProviderRefusal(explained, own, 'openrouter')).toBe(explained);
  });

  it('says the workspace key was refused, not that the provider is down (issue #225)', () => {
    const failure = explainProviderRefusal(
      {
        code: 'ai_provider_unavailable',
        message: 'OpenRouter responded with 401: User not found.',
        status: 401,
      },
      own,
      'openrouter',
    );
    expect(failure.code).toBe('ai_provider_unavailable');
    expect(failure.diagnosis).toEqual({
      key: 'keyRefused',
      args: { reason: 'invalid', provider: 'openrouter', model, ownKey: true },
    });
  });

  it('tells empty credits apart, and names the deployment when its plan refused', () => {
    const credits = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'OpenRouter responded with 402', status: 402 },
      turn('openrouter', false),
      'openrouter',
    );
    expect(credits.diagnosis?.args).toMatchObject({ reason: 'credits', ownKey: false });

    // A subscription run is the deployment's key even where the workspace has
    // one; with no `start` seen, the run's own provider is the one that refused.
    const cline = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'Cline responded with 401', status: 401 },
      turn('cline', true),
      '',
    );
    expect(cline.diagnosis?.args).toMatchObject({ provider: 'cline', ownKey: false });
  });

  it('leaves a refusal that is not about the key unexplained', () => {
    for (const status of [400, 403, 429, 500, undefined]) {
      const failure = { code: 'ai_provider_unavailable', message: 'x', status };
      expect(explainProviderRefusal(failure, own, 'openrouter').diagnosis).toBeUndefined();
    }
  });

  it('names OpenRouter and the workspace key when a subscription turn fell back to it', () => {
    const failure = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'OpenRouter responded with 402', status: 402 },
      turn('cline', true),
      'openrouter',
    );
    expect(failure.diagnosis?.args).toMatchObject({ provider: 'openrouter', ownKey: true });
  });
});

describe("a refusal of the person's own connection (issue #406)", () => {
  const model = 'synthetic/deepseek-v4.1-flash-1214';
  function personalTurn(tried: number, ordered: boolean) {
    return {
      run: { provider: 'synthetic', model } as RunExecutionInput['run'],
      workspaceKey: false,
      personal: { ordered, fallbacks: tried, tried },
    };
  }

  it('says the refused key was the person’s own', () => {
    const failure = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'Synthetic responded with 401', status: 401 },
      personalTurn(0, false),
      'synthetic',
    );
    expect(failure.diagnosis).toEqual({
      key: 'keyRefused',
      args: { reason: 'invalid', provider: 'synthetic', model, ownKey: true, personal: true },
    });
  });

  it('explains a quota or rate limit without an order, so the person can set one', () => {
    const failure = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'Synthetic responded with 429', status: 429 },
      personalTurn(0, false),
      'synthetic',
    );
    expect(failure.diagnosis).toEqual({
      key: 'personalProviderFailed',
      args: {
        reason: 'rate_limit',
        provider: 'synthetic',
        model,
        fallbacksTried: 0,
        ordered: false,
      },
    });
  });

  it('names how many of the ordered connections were asked when the last one is down', () => {
    const failure = explainProviderRefusal(
      { code: 'ai_provider_unavailable', message: 'OpenRouter responded with 503', status: 503 },
      personalTurn(1, true),
      'openrouter',
    );
    expect(failure.diagnosis).toMatchObject({
      key: 'personalProviderFailed',
      args: { reason: 'outage', provider: 'openrouter', fallbacksTried: 1, ordered: true },
    });
  });

  it('counts every turn of the run as the person’s own', () => {
    const payer = new RunPayer({
      prisma: {} as RunExecutionInput['prisma'],
      run: { id: 'run', provider: 'synthetic', model } as RunExecutionInput['run'],
      logger: {} as RunExecutionInput['logger'],
      timeline: {} as RunExecutionInput['timeline'],
      workspaceKey: false,
      personal: { ordered: false, fallbacks: 0, tried: 0 },
    });
    expect(payer.paid).toBe(true);
  });
});
