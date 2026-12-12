import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { type WorkerEnv } from '@exocortex/config';
import { createLogger } from '@exocortex/logger';

import { buildToolRunnerFactory } from './api-access';
import { type ToolRunnerFactoryInput } from './tool-runner';

const logger = createLogger({ name: 'api-access-test', level: 'silent' });

const env = {
  API_URL: 'http://127.0.0.1:1',
  SERVICE_TOKEN_SECRET: randomBytes(32).toString('hex'),
  SERVICE_TOKEN_TTL_SECONDS: 60,
} as WorkerEnv;

const perRun: ToolRunnerFactoryInput = {
  userId: 'user-1',
  includeMutating: true,
  mutationPolicy: 'guarded',
  writeMode: 'direct',
  webFetchesPerRun: 8,
  // Words the keyword selection reads as `workflows` and nothing else.
  taskText: 'Wie läuft unser Workflow ab?',
  requiredDomains: [],
  allowedDomains: null,
  confinedWorkspaceId: null,
  confinedPageRootId: null,
  externalTools: null,
  toolCallTimeoutMs: 1_000,
  agentSession: { externalId: 'ai-run-test', label: 'eXocortex KI' },
  runId: 'run-test',
};

describe('buildToolRunnerFactory', () => {
  it('offers the domains the routing chose, not the keyword selection (issue #376)', () => {
    const factory = buildToolRunnerFactory(env, logger)!;
    const runner = factory({ ...perRun, offeredDomains: ['core', 'pages', 'lifecycle'] });

    const offered = runner.toolContext().domains;
    expect(offered).toContain('lifecycle');
    expect(offered).not.toContain('workflows');
  });

  it('falls back to the keywords when nobody chose', () => {
    const runner = buildToolRunnerFactory(env, logger)!(perRun);

    expect(runner.toolContext().domains).toContain('workflows');
  });

  it('builds no runner without a service token secret', () => {
    expect(buildToolRunnerFactory({ ...env, SERVICE_TOKEN_SECRET: undefined }, logger)).toBeNull();
  });
});
