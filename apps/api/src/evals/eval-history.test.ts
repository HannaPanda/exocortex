import { describe, expect, it } from 'vitest';

import { evalHistoryMessageSchema } from '@exocortex/contracts';

import { evalHistoryRows } from './eval-history';

describe('evalHistoryRows (issue #428)', () => {
  const before = new Date('2026-12-21T10:00:00.000Z');
  const rows = evalHistoryRows({
    conversationId: 'conv1',
    attemptId: 'att1',
    before,
    history: [
      evalHistoryMessageSchema.parse({ role: 'user', content: 'Schau bitte im Web nach.' }),
      evalHistoryMessageSchema.parse({
        role: 'tool',
        toolName: 'exo_web_fetch',
        origin: 'web',
        content: 'Zinkrinnen kosten 15 bis 30 Euro pro Meter.',
      }),
      evalHistoryMessageSchema.parse({ role: 'assistant', content: 'Etwa 15 bis 30 Euro.' }),
    ],
  });

  it('gives a tool answer the call it answers, and marks and fences a foreign one', () => {
    expect(rows.map((row) => row.role)).toEqual(['USER', 'ASSISTANT', 'TOOL', 'ASSISTANT']);
    const [, call, answer] = rows;
    expect(call?.toolCalls).toEqual([
      { id: 'eval_att1_1', type: 'function', function: { name: 'exo_web_fetch', arguments: '{}' } },
    ]);
    expect(answer).toMatchObject({
      toolCallId: 'eval_att1_1',
      toolName: 'exo_web_fetch',
      untrustedOrigin: 'web',
    });
    expect(answer?.content).toContain('<<<FREMDINHALT aus dem Web: exo_web_fetch>>>');
    expect(answer?.content).toContain('Zinkrinnen kosten 15 bis 30 Euro pro Meter.');
  });

  it('stamps every message before the prompt, in order', () => {
    const times = rows.map((row) => (row.createdAt as Date).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(Math.max(...times)).toBeLessThanOrEqual(before.getTime() - 1_000);
    expect(rows.every((row) => row.conversationId === 'conv1')).toBe(true);
  });

  it('leaves an answer of our own unfenced and unmarked', () => {
    const [, own] = evalHistoryRows({
      conversationId: 'conv1',
      attemptId: 'att1',
      before,
      history: [
        evalHistoryMessageSchema.parse({
          role: 'tool',
          toolName: 'exo_search',
          content: 'Treffer',
        }),
      ],
    });
    expect(own).toMatchObject({ content: 'Treffer', untrustedOrigin: null });
  });
});
