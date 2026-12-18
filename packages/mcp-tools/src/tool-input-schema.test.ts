import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { EXOCORTEX_TOOLS } from './catalog.js';
import { defineTool } from './tool.js';

describe('tool input schema', () => {
  it('gives a union of objects a top-level type "object"', () => {
    const tool = defineTool({
      name: 'exo_union_example',
      description: 'example',
      inputSchema: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
      surfaces: ['mcp'],
      domain: 'chats',
      mutating: false,
      async execute() {
        return { text: '' };
      },
    });
    expect(tool.jsonSchema).toMatchObject({ type: 'object', anyOf: expect.any(Array) });
  });

  it('declares type "object" for every registered tool', () => {
    const missing = EXOCORTEX_TOOLS
      .filter((tool) => (tool.jsonSchema as { type?: unknown }).type !== 'object')
      .map((tool) => tool.name);
    expect(missing).toEqual([]);
  });
});
