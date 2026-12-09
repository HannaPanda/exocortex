import { type Node as PmNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';

import { getExocortexSchema } from '@exocortex/editor';

import { describeTableRemoval } from './block-removal';

const schema = getExocortexSchema();

/** Builds one node of the given type, and says so when the schema has none. */
function node(type: string, content?: PmNode | readonly PmNode[]): PmNode {
  const nodeType = schema.nodes[type];
  if (nodeType === undefined) throw new Error(`unknown node type: ${type}`);
  const built = nodeType.createAndFill(null, content === undefined ? null : [content].flat());
  if (built === null) throw new Error(`cannot build node: ${type}`);
  return built;
}

/** A table of the given shape, filled with one word per cell. */
function table(rows: number, columns: number): PmNode {
  const cell = (): PmNode => node('tableCell', node('paragraph', schema.text('Zelle')));
  const row = (): PmNode =>
    node(
      'tableRow',
      Array.from({ length: columns }, () => cell()),
    );
  return node(
    'table',
    Array.from({ length: rows }, () => row()),
  );
}

describe('describeTableRemoval', () => {
  it('says how big the table was', () => {
    expect(describeTableRemoval(table(3, 4))).toEqual({ rows: 3, columns: 4 });
  });
});
