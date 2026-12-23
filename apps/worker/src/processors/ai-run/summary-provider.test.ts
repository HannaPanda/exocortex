import { describe, expect, it, vi } from 'vitest';

import { type AiGenerateRequest, type AiProvider, MockAiProvider } from '@exocortex/ai';
import { type Settings } from '@exocortex/contracts';

import { summaryProviderFor } from './summary-provider';

describe('summaryProviderFor', () => {
  it('counts a summary under the model that wrote it, not the configured one', async () => {
    const mock = new MockAiProvider();
    const asked: AiGenerateRequest[] = [];
    const own: AiProvider = {
      id: mock.id,
      capabilities: mock.capabilities,
      generate: (request) => {
        asked.push(request);
        return mock.generate(request);
      },
      stream: (request) => mock.stream(request),
    };
    const charged = vi.fn();
    const provider = summaryProviderFor({
      dependencies: { charge: () => charged },
      run: { model: 'mock/own' },
      settings: { 'ai.compactionModelSlug': 'mock/small' } as Settings,
      resolution: { provider: own, key: {}, billing: null } as never,
    });
    await provider.generate({
      model: 'mock/small',
      messages: [{ role: 'user', content: 'x' }],
      correlationId: 'c',
    });
    expect(asked[0]?.model).toBe('mock/own');
    expect(charged).toHaveBeenCalledWith(expect.objectContaining({ model: 'mock/own' }));
  });
});
