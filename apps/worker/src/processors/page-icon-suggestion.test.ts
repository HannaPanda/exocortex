import { describe, expect, it, vi } from 'vitest';

import { type AiProvider } from '@exocortex/ai';
import { type Settings } from '@exocortex/contracts';

import { WorkspaceKeyUnreadableError } from '../ai-key';

import { type ImageRunRecord } from './image-run';
import {
  createPageIconSuggestionProcessor,
  pageIconPromptText,
  parseSuggestedIcons,
} from './page-icon-suggestion';

/** Page symbols suggested from a page (issue #351): what the model reads and what survives. */

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function job(overrides: Partial<{ title: string; topics: string[]; passage: string }> = {}) {
  return {
    payload: {
      correlationId: 'c1',
      documentId: 'doc123456',
      workspaceId: 'ws1',
      userId: 'u1',
      model: 'chat/model',
      provider: 'openrouter',
      title: 'Urlaub in Norwegen',
      topics: ['Fjorde', 'Anreise'],
      passage: 'Planung der Reise im Sommer.',
      ...overrides,
    },
    logger,
  } as unknown as Parameters<ReturnType<typeof createPageIconSuggestionProcessor>>[0];
}

function setup(input: { answer?: string | Error; key?: Error; smallModel?: string | null }) {
  const generate = vi.fn(async () => {
    if (input.answer instanceof Error) throw input.answer;
    return {
      text: input.answer ?? '🏔️\nlucide:mountain',
      usage: { inputTokens: 120, outputTokens: 20 },
      finishReason: 'stop',
      toolCalls: [],
    };
  });
  const provider = { id: 'openrouter', generate } as unknown as AiProvider;
  const providerFor = vi.fn(async () => {
    if (input.key !== undefined) throw input.key;
    const connection = {
      id: 'aic_ws',
      scope: 'WORKSPACE' as const,
      provider: 'openrouter',
      ownerUserId: null,
      reason: 'policy' as const,
    };
    return {
      provider,
      key: { apiKey: 'k', usedOwnKey: true, connection },
      openRouter: provider,
      primary: connection,
    };
  });
  const records: ImageRunRecord[] = [];
  const processor = createPageIconSuggestionProcessor({
    settings: async () =>
      ({ 'ai.compactionModelSlug': input.smallModel ?? null }) as unknown as Settings,
    providerFor,
    recordRun: async (record) => {
      records.push(record);
    },
  });
  return { processor, generate, records };
}

describe('parseSuggestedIcons', () => {
  it('keeps emoji and Lucide names, with or without the prefix', () => {
    expect(parseSuggestedIcons('🚀\nrocket\nlucide:book-open\n- 📚\n2. `plane`')).toEqual([
      '🚀',
      'lucide:rocket',
      'lucide:book-open',
      '📚',
      'lucide:plane',
    ]);
  });

  it('drops names Lucide does not draw, words and duplicates', () => {
    expect(parseSuggestedIcons('not-an-icon-xyz\nHier sind Vorschläge:\n🚀\n🚀 Rakete')).toEqual([
      '🚀',
    ]);
  });

  it('reads a comma-separated line and stops at eight', () => {
    const icons = parseSuggestedIcons('rocket, plane, book, house, star, heart, sun, moon, cloud');
    expect(icons).toHaveLength(8);
  });

  it('keeps a flag and a joined emoji as one symbol', () => {
    expect(parseSuggestedIcons('🇳🇴\n👩‍💻')).toEqual(['🇳🇴', '👩‍💻']);
  });
});

describe('pageIconPromptText', () => {
  it('names only what is there', () => {
    expect(pageIconPromptText({ title: 'Notizen', topics: [], passage: '' })).toBe(
      'Titel: Notizen',
    );
  });
});

describe('createPageIconSuggestionProcessor', () => {
  it('answers the symbols and records one SUGGESTION run', async () => {
    const { processor, records, generate } = setup({});
    await expect(processor(job())).resolves.toEqual({
      outcome: 'suggested',
      icons: ['🏔️', 'lucide:mountain'],
    });
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ model: 'chat/model' }));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: 'SUGGESTION',
      workspaceId: 'ws1',
      documentId: 'doc123456',
      status: 'COMPLETED',
      billing: { connectionId: 'aic_ws', scope: 'WORKSPACE', reason: 'policy' },
    });
  });

  it('uses the configured small model', async () => {
    const { processor, generate } = setup({ smallModel: 'small/model' });
    await processor(job());
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ model: 'small/model' }));
  });

  it('asks nothing for a page without anything to read', async () => {
    const { processor, generate, records } = setup({});
    await expect(processor(job({ title: '', topics: [], passage: '' }))).resolves.toEqual({
      outcome: 'failed',
      reason: 'nothing_to_suggest',
    });
    expect(generate).not.toHaveBeenCalled();
    expect(records).toHaveLength(0);
  });

  it('records a failed call and says so', async () => {
    const { processor, records } = setup({ answer: new Error('boom') });
    await expect(processor(job())).resolves.toEqual({
      outcome: 'failed',
      reason: 'provider_failed',
    });
    expect(records[0]).toMatchObject({ status: 'FAILED', errorCode: 'provider_failed' });
  });

  it('treats an answer without a usable symbol as a failure', async () => {
    const { processor } = setup({ answer: 'Ich weiß es nicht.' });
    await expect(processor(job())).resolves.toEqual({
      outcome: 'failed',
      reason: 'provider_failed',
    });
  });

  it('says when the workspace key cannot be read', async () => {
    const { processor } = setup({ key: new WorkspaceKeyUnreadableError('undecryptable') });
    await expect(processor(job())).resolves.toEqual({
      outcome: 'failed',
      reason: 'key_unreadable',
    });
  });
});
