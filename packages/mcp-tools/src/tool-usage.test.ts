import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { type ToolUsageCall } from '@exocortex/contracts';

import { type ExocortexApiClient, ExocortexApiError } from './client.js';
import { WriteConfirmationGate } from './confirm.js';
import { createMcpRequestHandler } from './protocol.js';
import { type AnyToolDefinition, defineTool } from './tool.js';
import { createToolUsageReporter, toolCallOutcome } from './tool-usage.js';

/**
 * Counting tool calls (issue #402, ADR-125): what the shared handler tells
 * its transport about each call, and the stdio bin's reporter.
 */

const CLIENT: ExocortexApiClient = {
  async request(input) {
    return input.responseSchema.parse({ ok: true });
  },
  async upload(input) {
    return input.responseSchema.parse({ ok: true });
  },
};

function tool(
  name: string,
  flags: { mutating: boolean; irreversible?: boolean },
  run: () => Promise<{ text: string }> = async () => ({ text: name }),
): AnyToolDefinition {
  return defineTool({
    name,
    description: `Das Werkzeug ${name} für einen Test.`,
    inputSchema: z.object({ id: z.string() }),
    surfaces: ['mcp'],
    domain: 'core',
    ...flags,
    ...(flags.mutating ? { target: (input: { id: string }) => `thing:${input.id}` } : {}),
    execute: run,
  });
}

const readTool = tool('exo_page_read', { mutating: false });
const forbiddenTool = tool('exo_page_tree', { mutating: false }, async () => {
  throw new ExocortexApiError('forbidden', 'Not a member', 403, null);
});
const missingTool = tool('exo_page_backlinks', { mutating: false }, async () => {
  throw new ExocortexApiError('not_found', 'No such page', 404, null);
});
const brokenTool = tool('exo_search', { mutating: false }, async () => {
  throw new Error('a defect');
});
const deleteTool = tool('exo_page_delete', { mutating: true, irreversible: true });
const hiddenWrite = tool('exo_page_set_layout', { mutating: true });
const hiddenOther = tool('exo_share_list', { mutating: false });

function handler(
  counted: ToolUsageCall[],
  onToolCall: (call: ToolUsageCall) => void = (call) => counted.push(call),
) {
  return createMcpRequestHandler({
    client: CLIENT,
    tools: [readTool, forbiddenTool, missingTool, brokenTool, deleteTool],
    discovery: {
      catalogue: [readTool, hiddenWrite, hiddenOther],
      executable: ['exo_page_set_layout'],
    },
    gate: new WriteConfirmationGate(),
    onToolCall,
  });
}

async function call(handle: ReturnType<typeof handler>, name: string, args: unknown) {
  return handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
}

describe('counting tool calls (issue #402)', () => {
  it('counts a call that answered, an API refusal and an API error by their outcome', async () => {
    const counted: ToolUsageCall[] = [];
    const handle = handler(counted);
    await call(handle, 'exo_page_read', { id: 'a' });
    await call(handle, 'exo_page_tree', { id: 'a' });
    await call(handle, 'exo_page_backlinks', { id: 'a' });
    await call(handle, 'exo_page_read', {});
    expect(counted).toEqual([
      { tool: 'exo_page_read', outcome: 'ok' },
      { tool: 'exo_page_tree', outcome: 'refused' },
      { tool: 'exo_page_backlinks', outcome: 'error' },
      { tool: 'exo_page_read', outcome: 'error' },
    ]);
  });

  it('counts a defect as an error and still lets it reach the transport', async () => {
    const counted: ToolUsageCall[] = [];
    await expect(call(handler(counted), 'exo_search', { id: 'a' })).rejects.toThrow('a defect');
    expect(counted).toEqual([{ tool: 'exo_search', outcome: 'error' }]);
  });

  it('does not count a call held at the confirmation gate, only the confirmed one', async () => {
    const counted: ToolUsageCall[] = [];
    const handle = handler(counted);
    await call(handle, 'exo_page_delete', { id: 'a' });
    expect(counted).toEqual([]);
    await call(handle, 'exo_page_delete', { id: 'a' });
    expect(counted).toEqual([{ tool: 'exo_page_delete', outcome: 'ok' }]);
  });

  it('counts the tool a dispatcher ran with the dispatcher named, and the dispatcher beside it', async () => {
    const counted: ToolUsageCall[] = [];
    await call(handler(counted), 'exo_tool_write', {
      tool: 'exo_page_set_layout',
      arguments: { id: 'a' },
    });
    expect(counted).toEqual([
      { tool: 'exo_page_set_layout', outcome: 'ok', via: 'exo_tool_write' },
      { tool: 'exo_tool_write', outcome: 'ok' },
    ]);
  });

  it('counts a dispatcher kept from a tool by policy as refused, a wrong name as an error', async () => {
    const counted: ToolUsageCall[] = [];
    const handle = handler(counted);
    await call(handle, 'exo_tool_read', { tool: 'exo_share_list', arguments: { id: 'a' } });
    await call(handle, 'exo_tool_read', { tool: 'exo_no_such_tool', arguments: {} });
    expect(counted).toEqual([
      { tool: 'exo_tool_read', outcome: 'refused' },
      { tool: 'exo_tool_read', outcome: 'error' },
    ]);
  });

  it('answers the call when counting throws', async () => {
    const response = await call(
      handler([], () => {
        throw new Error('the counter is down');
      }),
      'exo_page_read',
      { id: 'a' },
    );
    expect(response).toMatchObject({ result: { isError: false } });
  });
});

describe('toolCallOutcome', () => {
  it('reads the outcome off the result alone', () => {
    expect(toolCallOutcome({ text: 'x' })).toBe('ok');
    expect(toolCallOutcome({ text: 'x', isError: true })).toBe('error');
    expect(toolCallOutcome({ text: 'x', isError: true, data: { status: 401 } })).toBe('refused');
    expect(
      toolCallOutcome({ text: 'x', isError: true, data: { error: 'tool_irreversible' } }),
    ).toBe('refused');
    expect(toolCallOutcome({ text: 'x', isError: true, data: { error: 'tool_unknown' } })).toBe(
      'error',
    );
  });
});

describe('the stdio reporter', () => {
  it('posts each call on its own request and never makes the caller wait', async () => {
    const sent: unknown[] = [];
    let release: () => void = () => undefined;
    const client: ExocortexApiClient = {
      async request(input) {
        sent.push({ method: input.method, path: input.path, body: input.body });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return input.responseSchema.parse({ counted: 1, ignored: 0 });
      },
      async upload(input) {
        return input.responseSchema.parse({});
      },
    };
    const reporter = createToolUsageReporter({ client, onError: () => undefined });
    reporter.record({ tool: 'exo_page_read', outcome: 'ok' });
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/tool-usage',
        body: { calls: [{ tool: 'exo_page_read', outcome: 'ok' }] },
      },
    ]);
    const settled = reporter.settle(1_000);
    release();
    await settled;
  });

  it('hands a failed report to onError and stops waiting after the grace period', async () => {
    const errors: string[] = [];
    const failing: ExocortexApiClient = {
      async request() {
        throw new Error('API unreachable');
      },
      async upload() {
        throw new Error('unused');
      },
    };
    const reporter = createToolUsageReporter({ client: failing, onError: (r) => errors.push(r) });
    reporter.record({ tool: 'exo_page_read', outcome: 'ok' });
    await reporter.settle(1_000);
    expect(errors).toEqual(['API unreachable']);

    const hanging: ExocortexApiClient = {
      request: () => new Promise(() => undefined),
      async upload() {
        throw new Error('unused');
      },
    };
    const slow = createToolUsageReporter({ client: hanging, onError: () => undefined });
    slow.record({ tool: 'exo_page_read', outcome: 'ok' });
    const started = Date.now();
    await slow.settle(20);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
