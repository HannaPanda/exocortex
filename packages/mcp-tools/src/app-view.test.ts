import { describe, expect, it } from 'vitest';

import { APP_VIEW_MIME_TYPE, FIGURE_VIEW_URI, readAppView } from './app-view.js';
import { type ExocortexApiClient } from './client.js';
import { createMcpRequestHandler } from './protocol.js';
import { FIGURE_TOOLS } from './tools/figures.js';

const client = {
  request: () => Promise.resolve({ ok: true, problem: null }),
} as unknown as ExocortexApiClient;

const ask = async (
  tools: Parameters<typeof createMcpRequestHandler>[0]['tools'],
  method: string,
  params: Record<string, unknown> = {},
) => createMcpRequestHandler({ client, tools })({ jsonrpc: '2.0', id: 1, method, params });

describe('the view of a figure (issue #424, ADR-154)', () => {
  it('is named by the tool and kept from calling it', async () => {
    const answer = await ask(FIGURE_TOOLS, 'tools/list');
    expect(answer).toMatchObject({
      result: {
        tools: [
          {
            name: 'exo_figure_check',
            _meta: { ui: { resourceUri: FIGURE_VIEW_URI, visibility: ['model'] } },
          },
        ],
      },
    });
  });

  it('is one document without an address to load from or a right to ask for', async () => {
    const answer = await ask(FIGURE_TOOLS, 'resources/read', { uri: FIGURE_VIEW_URI });
    const { contents } = (answer as { result: { contents: Record<string, unknown>[] } }).result;
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: FIGURE_VIEW_URI, mimeType: APP_VIEW_MIME_TYPE });
    expect(contents[0]?._meta).toEqual({ ui: { prefersBorder: true } });
    const html = String(contents[0]?.text);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    // Nothing is fetched: neither a script, a style nor a picture has an address.
    expect(html).not.toMatch(/<(?:script|link|img|iframe)[^>]*(?:src|href)=/iu);
  });

  it('is not served where no tool names it', async () => {
    expect(await ask([], 'resources/read', { uri: FIGURE_VIEW_URI })).toHaveProperty('error');
    expect(readAppView('ui://exocortex/other')).toBeNull();
  });

  it('tells the model that the person may see the figure already', async () => {
    const answer = await ask(FIGURE_TOOLS, 'tools/call', {
      name: 'exo_figure_check',
      arguments: { definition: '{}' },
    });
    expect(JSON.stringify(answer)).toContain('MCP Apps');
  });
});
