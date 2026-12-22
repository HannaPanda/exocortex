import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type ExocortexApiClient } from './client.js';
import { WriteConfirmationGate } from './confirm.js';
import { createMcpRequestHandler } from './protocol.js';
import { defineTool } from './tool.js';

const run = vi.fn(() => Promise.resolve({ text: 'weg' }));
const client = {} as ExocortexApiClient;

const destroy = defineTool({
  name: 'exo_test_destroy',
  domain: 'pages',
  description: 'Löscht eine Seite endgültig.',
  inputSchema: z.object({ id: z.string() }),
  mutating: true,
  destructive: true,
  irreversible: true,
  surfaces: ['mcp'],
  target: (input) => `document:${input.id}`,
  preview: () => Promise.resolve('Seite „Plan“ mit 3 Unterseiten'),
  execute: run,
});

type Caps = Record<string, unknown>;
const FORMS: Caps = { elicitation: {} };

interface Reply {
  resultType: string;
  isError?: boolean;
  requestState?: string;
  structuredContent?: { error?: string };
  content?: { text: string }[];
  inputRequests?: { confirm: { method: string; params: { message: string } } };
}

function setup(options: { askPerson?: boolean; gate?: WriteConfirmationGate; principal?: string }) {
  const handler = createMcpRequestHandler({
    client,
    tools: [destroy],
    gate: options.gate ?? new WriteConfirmationGate(),
    principal: options.principal ?? 'user_1',
    askPerson: options.askPerson ?? true,
  });
  return async (params: Record<string, unknown> = {}, caps: Caps = FORMS): Promise<Reply> => {
    const response = await handler({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: destroy.name,
        arguments: { id: 'p1' },
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': caps,
        },
      },
    });
    if (response === null || !('result' in response)) throw new Error('no result');
    return response.result as Reply;
  };
}

const answered = (asked: Reply, action: string) => ({
  requestState: asked.requestState,
  inputResponses: { confirm: { action, content: {} } },
});

describe('a call nothing undoes, put to the person (issue #445)', () => {
  it('asks with what would happen, and runs once on a yes', async () => {
    run.mockClear();
    const call = setup({});
    const asked = await call();
    expect(asked.resultType).toBe('input_required');
    expect(asked.inputRequests?.confirm.method).toBe('elicitation/create');
    const message = asked.inputRequests?.confirm.params.message ?? '';
    expect(message).toContain('Seite „Plan“ mit 3 Unterseiten');
    expect(message).toContain('nicht rückgängig');
    expect(run).not.toHaveBeenCalled();

    const done = await call(answered(asked, 'accept'));
    expect(done.resultType).toBe('complete');
    expect(done.content?.[0]?.text).toMatch(/^weg\n\n.*zugestimmt/);
    expect(run).toHaveBeenCalledTimes(1);

    // The same yes a second time is no yes.
    const again = await call(answered(asked, 'accept'));
    expect(again.structuredContent?.error).toBe('question_expired');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(['decline', 'cancel', 'nonsense'])('ends the call on %s', async (action) => {
    run.mockClear();
    const call = setup({});
    const asked = await call();
    const refused = await call(answered(asked, action));
    expect(refused).toMatchObject({
      isError: true,
      structuredContent: { error: 'declined_by_person' },
    });
    // Neither a late yes nor the repeat gets past the no.
    expect((await call(answered(asked, 'accept'))).structuredContent?.error).toBe(
      'question_expired',
    );
    expect((await call()).resultType).toBe('input_required');
    expect((await call()).resultType).toBe('input_required');
    expect(run).not.toHaveBeenCalled();
  });

  it('takes a yes for these arguments, this account and these minutes only', async () => {
    run.mockClear();
    const gate = new WriteConfirmationGate();
    const call = setup({ gate });
    const stranger = setup({ gate, principal: 'user_2' });

    const other = await call({
      ...answered(await call(), 'accept'),
      arguments: { id: 'p2' },
    });
    expect(other.structuredContent?.error).toBe('question_expired');
    const foreign = await stranger(answered(await call(), 'accept'));
    expect(foreign.structuredContent?.error).toBe('question_expired');
    const asked = await call();
    gate.prune(Date.now() + 10 * 60_000);
    expect((await call(answered(asked, 'accept'))).structuredContent?.error).toBe(
      'question_expired',
    );
    expect((await call({ requestState: 'made up', inputResponses: {} })).resultType).toBe(
      'input_required',
    );
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { what: 'the switch is off', askPerson: false, caps: FORMS },
    { what: 'the client cannot ask', askPerson: true, caps: {} },
    {
      what: 'the client opens addresses only',
      askPerson: true,
      caps: { elicitation: { url: {} } },
    },
  ])('keeps the repeated call when $what', async ({ askPerson, caps }) => {
    run.mockClear();
    const call = setup({ askPerson });
    const first = await call({}, caps);
    expect(first.resultType).toBe('complete');
    expect(first.content?.[0]?.text).toContain('NICHT ausgeführt');
    expect(run).not.toHaveBeenCalled();
    expect((await call({}, caps)).content?.[0]?.text).toBe('weg');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
