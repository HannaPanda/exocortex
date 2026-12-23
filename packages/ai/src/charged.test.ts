import { describe, expect, it } from 'vitest';

import { type AiCharge, chargedEmbeddings, chargedProvider } from './charged';
import { MockEmbeddingProvider } from './embedding-provider';
import { MockAiProvider } from './mock-provider';

const request = {
  messages: [{ role: 'user' as const, content: 'Hallo' }],
  model: 'test/model',
  correlationId: 'charged',
};

describe('the charged wrappers', () => {
  it('report one charge per answer, streamed or not, under the model asked for', async () => {
    const charges: AiCharge[] = [];
    const provider = chargedProvider(new MockAiProvider(), (charge) => charges.push(charge));
    await provider.generate(request);
    for await (const event of provider.stream(request)) void event;
    expect(charges.map((charge) => charge.model)).toEqual(['test/model', 'test/model']);
    expect(charges[0]?.outputTokens).toBeGreaterThan(0);
  });

  it('leave a missing embedding provider missing', () => {
    expect(chargedEmbeddings(null, () => undefined)).toBeNull();
    expect(chargedEmbeddings(new MockEmbeddingProvider(), () => undefined)?.id).toBe('mock');
  });
});
