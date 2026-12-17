import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';
import { ToolInputValidationError } from '../tool.js';

import { databaseQueryTool, databaseRowGetTool } from './database-rows.js';
import {
  databaseViewGetTool,
  databaseViewReorderTool,
  databaseViewUpdateTool,
  withOrderKeys,
} from './database-views.js';
import {
  databaseCreateTool,
  databaseOptionDeleteTool,
  databaseOptionUpdateTool,
  databasePropertyCreateTool,
  databasePropertyReorderTool,
  databaseSchemaTool,
} from './databases.js';

interface RecordedCall {
  kind: 'request' | 'upload';
  method?: string;
  path: string;
  body?: unknown;
  query?: unknown;
}

/** Hand-written fake client: records every call, answers with a fixed response. */
function createFakeClient(response: unknown): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({
        kind: 'request',
        method: input.method,
        path: input.path,
        body: input.body,
        query: input.query,
      });
      return input.responseSchema.parse(response);
    },
    async upload(input) {
      calls.push({ kind: 'upload', path: input.path });
      return input.responseSchema.parse(response);
    },
  };
  return { client, calls };
}

const rowDocument = {
  id: 'doc123456',
  workspaceId: 'ws1234567',
  parentId: 'col1234567',
  type: 'PAGE' as const,
  title: 'Rechnung schreiben',
  icon: null,
  iconColor: null,
  overviewMode: 'off',
  layout: 'narrow' as const,
  coverAttachmentId: null,
  coverPosition: 50,
  coverPreset: null,
  orderKey: 'a0',
  createdById: 'user1234',
  updatedById: 'user1234',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  archivedAt: null,
};

describe('databaseRowGetTool', () => {
  it('calls the row endpoint and reports the values of a real row', async () => {
    const { client, calls } = createFakeClient({
      row: {
        document: rowDocument,
        values: [{ propertyId: 'prop1234567', value: 'Erledigt' }],
      },
    });

    const result = await databaseRowGetTool.run(client, { documentId: 'doc123456' });

    expect(calls).toEqual([
      { kind: 'request', method: 'GET', path: '/api/documents/doc123456/row', body: undefined },
    ]);
    expect(result.text).toContain('Rechnung schreiben (id: doc123456)');
    expect(result.text).toContain('prop1234567: Erledigt');
  });

  it('names each value by its column when the answer carries the columns (issue #254)', async () => {
    const { client } = createFakeClient({
      row: {
        document: rowDocument,
        values: [{ propertyId: 'prop1234567', value: 'Erledigt' }],
      },
      properties: [
        {
          id: 'prop1234567',
          documentId: 'coll1234567',
          type: 'TEXT',
          name: 'Status',
          orderKey: 'a0',
          config: null,
          options: [],
          createdAt: '2026-11-27T10:00:00.000Z',
          updatedAt: '2026-11-27T10:00:00.000Z',
        },
      ],
    });

    const result = await databaseRowGetTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain('- Status (prop1234567): Erledigt');
  });

  it('names the files of a FILES cell, and says which one is gone (issue #245)', async () => {
    const { client } = createFakeClient({
      row: {
        document: rowDocument,
        values: [{ propertyId: 'files123456', value: ['attach12345', 'attach99999'] }],
        files: [
          { id: 'attach12345', filename: 'beleg.pdf', mimeType: 'application/pdf', byteSize: 10 },
        ],
      },
      properties: [
        {
          id: 'files123456',
          documentId: 'coll1234567',
          type: 'FILES',
          name: 'Belege',
          orderKey: 'a0',
          config: null,
          options: [],
          createdAt: '2026-11-27T10:00:00.000Z',
          updatedAt: '2026-11-27T10:00:00.000Z',
        },
      ],
    });

    const result = await databaseRowGetTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain(
      '- Belege (files123456): beleg.pdf (id: attach12345), (gelöscht, id: attach99999)',
    );
  });

  it('names the people of a PERSON cell beside their ids (issue #314)', async () => {
    const { client } = createFakeClient({
      row: {
        document: rowDocument,
        values: [{ propertyId: 'people12345', value: ['useranna01', 'usercarla1', 'usergone01'] }],
        people: [
          { id: 'useranna01', name: 'Anna', member: true },
          { id: 'usercarla1', name: 'Carla', member: false },
        ],
      },
      properties: [
        {
          id: 'people12345',
          documentId: 'coll1234567',
          type: 'PERSON',
          name: 'Zuständig',
          orderKey: 'a0',
          config: null,
          options: [],
          createdAt: '2026-11-28T10:00:00.000Z',
          updatedAt: '2026-11-28T10:00:00.000Z',
        },
      ],
    });

    const result = await databaseRowGetTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain(
      '- Zuständig (people12345): Anna (id: useranna01), Carla (kein Mitglied mehr, id: usercarla1), (gelöschtes Konto, id: usergone01)',
    );
  });

  it('says so, not an error, when the document is not a row', async () => {
    const { client } = createFakeClient({ row: null });

    const result = await databaseRowGetTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toBe('Seite doc123456 ist keine Datenbankzeile.');
    expect((result.data as { row: unknown }).row).toBeNull();
  });
});

describe('databaseSchemaTool', () => {
  it('reports the row count alongside the columns and views (issue #17)', async () => {
    const now = new Date().toISOString();
    const responsesByPath: Record<string, unknown> = {
      '/api/documents/col1234567': {
        id: 'col1234567',
        workspaceId: 'ws1234567',
        parentId: null,
        type: 'COLLECTION',
        title: 'Aufgaben',
        icon: null,
        iconColor: null,
        overviewMode: 'off',
        layout: 'full',
        coverAttachmentId: null,
        coverPosition: 50,
        coverPreset: null,
        orderKey: 'a0',
        createdById: 'user1234',
        updatedById: 'user1234',
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        access: 'write',
        breadcrumb: [],
        materializedAt: null,
        schemaVersion: 1,
        aiRuleMode: 'off',
        aiRuleTrigger: null,
        aiRulePriority: 100,
        createdByName: 'Owner',
        updatedByName: 'Owner',
        parentType: null,
        rowCount: 3,
        canShare: true,
        viaShare: false,
      },
      '/api/documents/col1234567/properties': {
        properties: [
          {
            id: 'prop1234567',
            documentId: 'col1234567',
            type: 'TEXT',
            name: 'Titel',
            orderKey: 'a0',
            config: null,
            options: [],
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      '/api/documents/col1234567/views': {
        views: [
          {
            id: 'view1234567',
            documentId: 'col1234567',
            type: 'TABLE',
            name: 'Tabelle',
            orderKey: 'a0',
            filters: { combinator: 'and', conditions: [] },
            sorts: [],
            groupByPropertyId: null,
            config: {},
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    };
    const calls: RecordedCall[] = [];
    const client: ExocortexApiClient = {
      async request(input) {
        calls.push({
          kind: 'request',
          method: input.method,
          path: input.path,
          body: input.body,
          query: input.query,
        });
        return input.responseSchema.parse(responsesByPath[input.path]);
      },
      async upload() {
        throw new Error('databaseSchemaTool never uploads');
      },
    };

    const result = await databaseSchemaTool.run(client, { documentId: 'col1234567' });

    expect(calls.map((call) => call.path).sort()).toEqual([
      '/api/documents/col1234567',
      '/api/documents/col1234567/properties',
      '/api/documents/col1234567/views',
    ]);
    expect(result.text).toContain('Zeilen: 3');
    expect(result.text).toContain('Titel');
    expect(result.text).toContain('Tabelle');
    expect((result.data as { rowCount: number | null }).rowCount).toBe(3);
  });
});

describe('databaseCreateTool', () => {
  it('creates the collection with its symbol, so no second call is needed', async () => {
    // `exo_page_create` used to be the way to a database with a symbol, via a
    // `type` it silently ignored (issue #41). The symbol has to arrive here
    // now, in the one call that also creates the columns.
    const { client, calls } = createFakeClient({
      ...rowDocument,
      id: 'col1234567',
      parentId: null,
      type: 'COLLECTION' as const,
      title: 'Aufgaben',
      icon: 'lucide:list-todo',
      iconColor: 'yellow',
    });

    const result = await databaseCreateTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Aufgaben',
      icon: 'lucide:list-todo',
      iconColor: 'yellow',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/api/workspaces/ws1234567/documents');
    expect(calls[0]?.body).toEqual({
      title: 'Aufgaben',
      parentId: undefined,
      type: 'COLLECTION',
      icon: 'lucide:list-todo',
      iconColor: 'yellow',
    });
    expect(result.text).toContain('Aufgaben');
  });
});

/**
 * The four capabilities the browser had on its own until ADR-025: renaming and
 * removing a select option, and moving a column or a view. Each is checked for
 * the path it builds, because a wrong one fails at runtime against the API and
 * nowhere earlier -- the catalogue talks HTTP and the type checker never sees
 * the join.
 */
describe('the capabilities that used to be drag-and-drop only', () => {
  it('renames one option without touching the others', async () => {
    const { client, calls } = createFakeClient({
      id: 'opt123456',
      label: 'Erledigt',
      color: 'green',
      orderKey: 'a0',
    });

    const result = await databaseOptionUpdateTool.run(client, {
      documentId: 'col1234567',
      propertyId: 'prop123456',
      optionId: 'opt123456',
      label: 'Erledigt',
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'PATCH',
        path: '/api/documents/col1234567/properties/prop123456/options/opt123456',
        body: { label: 'Erledigt' },
        query: undefined,
      },
    ]);
    expect(result.text).toContain('Erledigt');
  });

  it('refuses an option update that changes nothing', async () => {
    const { client, calls } = createFakeClient({});

    // The refine that `.extend()` drops has to be re-applied by hand, so this
    // is the assertion that the copy in the tool is still there.
    await expect(
      databaseOptionUpdateTool.run(client, {
        documentId: 'col1234567',
        propertyId: 'prop123456',
        optionId: 'opt123456',
      }),
    ).rejects.toThrow(ToolInputValidationError);
    expect(calls).toHaveLength(0);
  });

  it('removes one option', async () => {
    const { client, calls } = createFakeClient({ deleted: true });

    await databaseOptionDeleteTool.run(client, {
      documentId: 'col1234567',
      propertyId: 'prop123456',
      optionId: 'opt123456',
    });

    expect(calls[0]?.method).toBe('DELETE');
    expect(calls[0]?.path).toBe(
      '/api/documents/col1234567/properties/prop123456/options/opt123456',
    );
  });

  it('moves a column to the front with a null anchor', async () => {
    const { client, calls } = createFakeClient({
      id: 'prop123456',
      documentId: 'col1234567',
      name: 'Status',
      type: 'SELECT',
      config: {},
      options: [],
      orderKey: 'a0',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const result = await databasePropertyReorderTool.run(client, {
      documentId: 'col1234567',
      propertyId: 'prop123456',
      afterPropertyId: null,
    });

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.path).toBe('/api/documents/col1234567/properties/prop123456/reorder');
    expect(calls[0]?.body).toEqual({ afterPropertyId: null, beforePropertyId: undefined });
    expect(result.text).toContain('Status');
  });

  it('moves a view behind another one', async () => {
    const { client, calls } = createFakeClient({
      id: 'view123456',
      documentId: 'col1234567',
      name: 'Board',
      type: 'BOARD',
      filters: { combinator: 'and', conditions: [] },
      sorts: [],
      groupByPropertyId: null,
      config: {},
      orderKey: 'a1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await databaseViewReorderTool.run(client, {
      documentId: 'col1234567',
      viewId: 'view123456',
      afterViewId: 'view000000',
    });

    expect(calls[0]?.path).toBe('/api/documents/col1234567/views/view123456/reorder');
    expect(calls[0]?.body).toEqual({ afterViewId: 'view000000' });
  });
});

describe('databaseQueryTool (issue #255)', () => {
  it('writes a whole day as the day and keeps a time as the UTC instant', async () => {
    const now = new Date().toISOString();
    const property = (id: string, name: string, config: Record<string, unknown>) => ({
      id,
      documentId: 'col1234567',
      type: 'DATE',
      name,
      orderKey: 'a0',
      config,
      options: [],
      createdAt: now,
      updatedAt: now,
    });
    const responsesByPath: Record<string, unknown> = {
      '/api/documents/col1234567/rows/query': {
        rows: [
          {
            document: rowDocument,
            values: [
              { propertyId: 'propdue1234', value: '2026-02-27T00:00:00.000Z' },
              {
                propertyId: 'propmeet123',
                value: {
                  start: '2026-11-26T11:00:00.000Z',
                  end: '2026-11-26T11:15:00.000Z',
                  allDay: false,
                },
              },
              {
                propertyId: 'propaway123',
                value: {
                  start: '2026-02-27T00:00:00.000Z',
                  end: '2026-12-31T00:00:00.000Z',
                  allDay: true,
                },
              },
            ],
          },
        ],
        nextCursor: null,
      },
      '/api/documents/col1234567/properties': {
        properties: [
          property('propdue1234', 'Fällig', { includeTime: false }),
          property('propmeet123', 'Termin', { includeTime: true, isRange: true }),
          property('propaway123', 'Abwesend', { includeTime: true, isRange: true }),
        ],
      },
    };
    const client: ExocortexApiClient = {
      async request(input) {
        return input.responseSchema.parse(responsesByPath[input.path]);
      },
      async upload() {
        throw new Error('no upload expected');
      },
    };

    const result = await databaseQueryTool.run(client, { documentId: 'col1234567' });

    expect(result.text).toContain('| 2026-02-27 |');
    expect(result.text).toContain('2026-11-26T11:00:00.000Z bis 2026-11-26T11:15:00.000Z');
    expect(result.text).toContain('2026-02-27 bis 2026-12-31');
    expect(result.text).not.toContain('2026-02-27T00:00:00.000Z');
    // The data stays exactly what the API answered.
    expect(JSON.stringify(result.data)).toContain('2026-02-27T00:00:00.000Z');
  });
});

/**
 * Issue #340: an agent building a database could set a view but not read it
 * back, needed a call per select option, and had to guess the `orderKey`
 * format of a view's column list.
 */
describe('reading a view back and the column list of a view (issue #340)', () => {
  const now = new Date().toISOString();
  const property = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    documentId: 'col1234567',
    type: 'TEXT',
    name,
    orderKey: 'a0',
    config: null,
    options: [],
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
  const view = {
    id: 'view1234567',
    documentId: 'col1234567',
    type: 'TABLE',
    name: 'Offen',
    orderKey: 'a0',
    filters: {
      combinator: 'and',
      conditions: [{ propertyId: 'propstatus1', operator: 'equals', value: 'opt1234567' }],
    },
    sorts: [{ propertyId: 'title', direction: 'asc' }],
    groupByPropertyId: null,
    config: {
      visibleProperties: [
        { propertyId: 'propnummer1', visible: true, orderKey: '0000' },
        { propertyId: 'propstatus1', visible: false, orderKey: '0001' },
      ],
      columnWidths: { title: 240 },
    },
    createdAt: now,
    updatedAt: now,
  };
  const responsesByPath: Record<string, unknown> = {
    '/api/documents/col1234567/properties': {
      properties: [
        property('propstatus1', 'Status', {
          type: 'SELECT',
          options: [{ id: 'opt1234567', label: 'Offen', color: 'gray', orderKey: 'a0' }],
        }),
        property('propnotiz11', 'Notiz'),
        property('propnummer1', 'Nummer', {
          type: 'UNIQUE_ID',
          config: { prefix: 'DA' },
          nextNumber: 43,
        }),
      ],
    },
    '/api/documents/col1234567/views': { views: [view] },
  };
  const client: ExocortexApiClient = {
    async request(input) {
      return input.responseSchema.parse(responsesByPath[input.path]);
    },
    async upload() {
      throw new Error('not used');
    },
  };

  it('answers with the settings in the shape exo_database_view_update takes', async () => {
    const result = await databaseViewGetTool.run(client, { documentId: 'col1234567' });
    const data = result.data as {
      settings: { filters: unknown; sorts: unknown; config: { columnWidths: unknown } };
      columns: { name: string; visible: boolean }[];
    };

    expect(data.settings.filters).toEqual(view.filters);
    expect(data.settings.sorts).toEqual(view.sorts);
    expect(data.settings.config.columnWidths).toEqual({ title: 240 });
    // Listed columns by key, the unlisted one behind them and visible.
    expect(data.columns).toEqual([
      expect.objectContaining({ name: 'Nummer', visible: true }),
      expect.objectContaining({ name: 'Status', visible: false }),
      expect.objectContaining({ name: 'Notiz', visible: true }),
    ]);
    // A UNIQUE_ID column names its settings (issue #339), a choice its options.
    expect(result.text).toContain('Präfix: DA, nächste Nummer: 43');
    expect(result.text).toContain('Optionen: Offen (gray, id: opt1234567)');
    expect(result.text).toContain('ausgeblendet');
    expect(result.text).toContain('"columnWidths"');
  });

  it('names the views there are when the one asked for is not one of them', async () => {
    const result = await databaseViewGetTool.run(client, {
      documentId: 'col1234567',
      viewId: 'viewmissing',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Offen (id: view1234567)');
  });

  it('works the order keys out from the list order when one is missing', () => {
    expect(
      withOrderKeys([
        { propertyId: 'propnotiz11', visible: true },
        { propertyId: 'propstatus1', visible: false, orderKey: 'zz' },
      ]),
    ).toEqual([
      { propertyId: 'propnotiz11', visible: true, orderKey: '0000' },
      { propertyId: 'propstatus1', visible: false, orderKey: '0001' },
    ]);
    expect(withOrderKeys([{ propertyId: 'propnotiz11', visible: true, orderKey: 'b' }])).toEqual([
      { propertyId: 'propnotiz11', visible: true, orderKey: 'b' },
    ]);
  });

  it('sends the keyed list to the view endpoint', async () => {
    const { client: fake, calls } = createFakeClient(view);
    await databaseViewUpdateTool.run(fake, {
      documentId: 'col1234567',
      viewId: 'view1234567',
      config: {
        rowHeight: 'tall',
        visibleProperties: [
          { propertyId: 'propstatus1', visible: true },
          { propertyId: 'propnotiz11', visible: false },
        ],
      },
    });
    expect(calls[0]?.path).toBe('/api/documents/col1234567/views/view1234567');
    expect(calls[0]?.body).toEqual({
      config: {
        rowHeight: 'tall',
        visibleProperties: [
          { propertyId: 'propstatus1', visible: true, orderKey: '0000' },
          { propertyId: 'propnotiz11', visible: false, orderKey: '0001' },
        ],
      },
    });
  });

  it('sets and clears a calendar colour column and reads it back (issue #408)', async () => {
    const { client: fake, calls } = createFakeClient(view);
    await databaseViewUpdateTool.run(fake, {
      documentId: 'col1234567',
      viewId: 'view1234567',
      config: { colorPropertyId: 'propstatus1' },
    });
    await databaseViewUpdateTool.run(fake, {
      documentId: 'col1234567',
      viewId: 'view1234567',
      config: { colorPropertyId: null },
    });
    expect(calls.map((call) => call.body)).toEqual([
      { config: { colorPropertyId: 'propstatus1' } },
      { config: { colorPropertyId: null } },
    ]);

    const coloured = { ...view, type: 'CALENDAR', config: { colorPropertyId: 'propstatus1' } };
    const reading: ExocortexApiClient = {
      async request(input) {
        const body =
          input.path === '/api/documents/col1234567/views'
            ? { views: [coloured] }
            : responsesByPath[input.path];
        return input.responseSchema.parse(body);
      },
      async upload() {
        throw new Error('not used');
      },
    };
    const result = await databaseViewGetTool.run(reading, { documentId: 'col1234567' });
    const data = result.data as { settings: { config: { colorPropertyId: unknown } } };
    expect(data.settings.config.colorPropertyId).toBe('propstatus1');
  });

  it('creates a choice column with its options in one call', async () => {
    const { client: fake, calls } = createFakeClient(
      property('propstatus1', 'Status', {
        type: 'SELECT',
        options: [
          { id: 'opt1234567', label: 'Offen', color: 'gray', orderKey: 'a0' },
          { id: 'opt7654321', label: 'Erledigt', color: 'green', orderKey: 'a1' },
        ],
      }),
    );
    const result = await databasePropertyCreateTool.run(fake, {
      documentId: 'col1234567',
      type: 'SELECT',
      name: 'Status',
      options: [
        { label: 'Offen', color: 'gray' },
        { label: 'Erledigt', color: 'green' },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({
      options: [
        { label: 'Offen', color: 'gray' },
        { label: 'Erledigt', color: 'green' },
      ],
    });
    expect(result.text).toContain('mit 2 Option(en)');
  });
});
