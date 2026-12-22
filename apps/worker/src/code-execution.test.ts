import { describe, expect, it } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { createCodeExecution } from './code-execution';

/** The parts of issue #209 that need no container: the budget and an absent broker. */
describe('code execution without a broker', () => {
  const execution = (maxExecutions: number) =>
    createCodeExecution({
      socketPath: '/nonexistent/exocortex-broker.sock',
      maxExecutions,
      logger: createLogger({ name: 'code-execution-test', level: 'silent' }),
    });
  const call = { args: { code: 'print(1)' }, untrustedOrigins: [], correlationId: 'c' } as const;

  it('says that Python is not there instead of failing the run', async () => {
    const result = await execution(3).execute(call);
    expect(result).toMatchObject({
      isError: true,
      refused: false,
      failureCode: 'code_unavailable',
    });
  });

  it('refuses the program after the last one the run may start', async () => {
    const one = execution(1);
    await one.execute(call);
    expect(await one.execute(call)).toMatchObject({ refused: true, failureCode: 'code_budget' });
  });

  it('refuses arguments it does not know without spending the budget', async () => {
    const one = execution(1);
    expect(await one.execute({ ...call, args: { code: '' } })).toMatchObject({
      failureCode: 'invalid_input',
    });
    expect(await one.execute(call)).toMatchObject({ failureCode: 'code_unavailable' });
  });
});
