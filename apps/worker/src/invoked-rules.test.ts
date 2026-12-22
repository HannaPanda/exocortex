import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import { formatInvokedRules, type InvokedRule, loadInvokedRules } from './invoked-rules';

const RULES = [
  { id: 'rezeptrule', title: 'Rezept' },
  { id: 'terminrule', title: 'Termin' },
];

/** Messages newest first, as the query asks for them. */
function prismaWith(messages: string[]): PrismaClient {
  return {
    aiConversationMessage: {
      findMany: () => Promise.resolve(messages.map((content) => ({ content }))),
    },
    document: { findMany: () => Promise.resolve(RULES) },
    documentContent: {
      findMany: ({ where }: { where: { documentId: { in: string[] } } }) =>
        Promise.resolve(
          where.documentId.in.map((documentId) => ({
            documentId,
            markdown: `Anweisung ${documentId}`,
            plainText: null,
          })),
        ),
    },
  } as unknown as PrismaClient;
}

const load = (messages: string[]) =>
  loadInvokedRules({
    prisma: prismaWith(messages),
    conversationId: 'conversation',
    workspaceId: 'workspace',
  });

describe('loadInvokedRules', () => {
  it('finds the rule a message calls and keeps it for the follow-up', async () => {
    expect(await load(['/rezept Linsensuppe'])).toMatchObject([
      { id: 'rezeptrule', latest: true, body: 'Anweisung rezeptrule' },
    ]);
    expect(await load(['und für vier?', '/rezept Linsensuppe'])).toMatchObject([
      { id: 'rezeptrule', latest: false },
    ]);
  });

  it('names each rule once, the newest call first, and none for prose', async () => {
    const found = await load(['/termin morgen', '/rezept A', '/termin gestern']);
    expect(found.map((rule) => [rule.id, rule.latest])).toEqual([
      ['terminrule', true],
      ['rezeptrule', false],
    ]);
    expect(await load(['ein rezept bitte', '/tmp/rezept'])).toEqual([]);
  });
});

describe('formatInvokedRules', () => {
  const rule = (body: string | null): InvokedRule => ({
    id: 'rezeptrule',
    title: 'Rezept',
    command: 'rezept',
    latest: true,
    body,
  });

  it('carries the whole text, or the way to load it, never a part', () => {
    const whole = formatInvokedRules([rule('Koche.')], 100);
    expect(whole.text).toContain('Koche.');
    expect(whole.embedded.has('rezeptrule')).toBe(true);
    const long = formatInvokedRules([rule('K'.repeat(101))], 100);
    expect(long.text).not.toContain('KKK');
    expect(long.text).toContain('exo_rules_load');
    expect(long.embedded.size).toBe(0);
  });

  it('says when the page is empty', () => {
    expect(formatInvokedRules([rule(' ')], 100).text).toContain('noch leer');
  });
});
