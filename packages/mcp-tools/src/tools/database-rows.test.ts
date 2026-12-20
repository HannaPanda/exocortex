import { describe, expect, it } from 'vitest';

import { type ForeignText } from '@exocortex/contracts';

import { type ExocortexApiClient } from '../client.js';

import { databaseQueryTool, databaseRowGetTool } from './database-rows.js';

const DB = 'collection_000001';
const ROW = 'row_000000000001';

/** Answers each route with a fixed body, unparsed: the tools only read what they need. */
function clientAnswering(answers: Record<string, unknown>): ExocortexApiClient {
  return {
    async request(input) {
      const answer = answers[input.path];
      if (answer === undefined) throw new Error(`unexpected ${input.path}`);
      return answer as never;
    },
    async upload(input) {
      return input.responseSchema.parse({});
    },
  };
}

function rowAnswer(foreignText: ForeignText): unknown {
  return {
    row: {
      document: { id: ROW, title: 'Termin' },
      values: [{ propertyId: 'prop_notes_000001', value: 'Bitte vorher lesen.' }],
    },
    properties: [{ id: 'prop_notes_000001', name: 'Beschreibung', type: 'TEXT', options: [] }],
    foreignText,
  };
}

function queryAnswers(foreignText: ForeignText): Record<string, unknown> {
  return {
    [`/api/documents/${DB}/rows/query`]: { rows: [], nextCursor: null, foreignText },
    [`/api/documents/${DB}/properties`]: { properties: [] },
  };
}

/**
 * A row's values can be text from outside this deployment (issue #425): a
 * calendar mirror's appointment, an AI fill's answer from a file. The API
 * says so for the reader, and the two reading tools hand it on, so the
 * built-in AI fences the answer and closes writing (ADR-030).
 */
describe('foreign text in database rows', () => {
  it('reports the origin the API names for a row', async () => {
    const result = await databaseRowGetTool.run(
      clientAnswering({
        [`/api/documents/${ROW}/row`]: rowAnswer({ origin: 'calendar', trusted: false }),
      }),
      { documentId: ROW },
    );
    expect(result.untrustedOrigin).toBe('calendar');
    expect(result.ownScreenedSource).toBeUndefined();
  });

  it("keeps writing open for the reader's own screened file", async () => {
    const result = await databaseRowGetTool.run(
      clientAnswering({
        [`/api/documents/${ROW}/row`]: rowAnswer({ origin: 'attachment', trusted: true }),
      }),
      { documentId: ROW },
    );
    expect(result.untrustedOrigin).toBe('attachment');
    expect(result.ownScreenedSource).toBe(true);
  });

  it('reports nothing for a row of our own', async () => {
    const result = await databaseRowGetTool.run(
      clientAnswering({ [`/api/documents/${ROW}/row`]: rowAnswer(null) }),
      { documentId: ROW },
    );
    expect(result.untrustedOrigin).toBeUndefined();
  });

  it('reports the origin the API names for a query', async () => {
    const foreign = await databaseQueryTool.run(
      clientAnswering(queryAnswers({ origin: 'calendar', trusted: false })),
      { documentId: DB },
    );
    expect(foreign.untrustedOrigin).toBe('calendar');

    const own = await databaseQueryTool.run(clientAnswering(queryAnswers(null)), {
      documentId: DB,
    });
    expect(own.untrustedOrigin).toBeUndefined();
  });
});
