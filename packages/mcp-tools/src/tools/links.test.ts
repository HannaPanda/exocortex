import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { knowledgeMapActivityTool, pageBacklinksTool, pageRelatedTool } from './links.js';

interface RecordedCall {
  method: string;
  path: string;
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
}

function createFakeClient(response: unknown): {
  client: ExocortexApiClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: ExocortexApiClient = {
    async request(input) {
      calls.push({
        method: input.method,
        path: input.path,
        ...(input.query === undefined ? {} : { query: input.query }),
      });
      return input.responseSchema.parse(response);
    },
    async upload(input) {
      return input.responseSchema.parse(response);
    },
  };
  return { client, calls };
}

const RESPONSE = {
  documentId: 'doc1234567',
  pending: false,
  incoming: [
    {
      id: 'link000001',
      kind: 'wikiMark',
      targetTitle: 'Deployment',
      blockId: null,
      context: 'Der Betrieb steht in Deployment beschrieben.',
      source: {
        id: 'src1234567',
        title: 'Betrieb',
        type: 'PAGE',
        icon: null,
        iconColor: null,
        archivedAt: null,
      },
    },
  ],
  outgoing: [
    {
      id: 'link000002',
      kind: 'mention',
      targetTitle: 'Gibt es nicht',
      blockId: null,
      context: 'Siehe Gibt es nicht.',
      target: null,
    },
  ],
};

describe('pageBacklinksTool', () => {
  it('reads the link endpoint and renders both directions', async () => {
    const { client, calls } = createFakeClient(RESPONSE);

    const result = await pageBacklinksTool.run(client, { documentId: 'doc1234567' });

    expect(calls).toEqual([{ method: 'GET', path: '/api/documents/doc1234567/links' }]);
    expect(result.text).toContain('Verweise auf diese Seite (1)');
    expect(result.text).toContain('Betrieb (id: src1234567, Wiki-Link)');
    expect(result.text).toContain('Der Betrieb steht in Deployment beschrieben.');
    expect(result.text).toContain('davon 1 unaufgelöst');
    expect(result.text).toContain('nicht auflösbar');
  });

  it('says why an Obsidian section link resolves to nothing (issue #197)', async () => {
    const { client } = createFakeClient({
      ...RESPONSE,
      outgoing: [
        {
          id: 'link000003',
          kind: 'wikiMark',
          targetTitle: '#Ziel und Planung',
          blockId: null,
          context: 'Siehe #Ziel und Planung.',
          target: null,
        },
      ],
    });
    const result = await pageBacklinksTool.run(client, {
      documentId: 'doc1234567',
      direction: 'outgoing',
    });
    expect(result.text).toContain('[[#…]] ist kein Abschnittslink');
    expect(result.text).toContain('[Ziel und Planung](#blockId)');
    expect(result.text).not.toContain('keine Seite mit diesem Titel');
  });

  it('restricts the output to one direction on request', async () => {
    const { client } = createFakeClient(RESPONSE);
    const result = await pageBacklinksTool.run(client, {
      documentId: 'doc1234567',
      direction: 'incoming',
    });
    expect(result.text).toContain('Verweise auf diese Seite');
    expect(result.text).not.toContain('Diese Seite verweist auf');
  });

  it('says so when nothing points at the page', async () => {
    const { client } = createFakeClient({ ...RESPONSE, incoming: [], outgoing: [] });
    const result = await pageBacklinksTool.run(client, { documentId: 'doc1234567' });
    expect(result.text).toContain('Keine Seite verweist auf diese Seite.');
    expect(result.text).toContain('Diese Seite verweist auf keine andere Seite.');
  });

  it('distinguishes "nothing there" from "not indexed yet"', async () => {
    const { client } = createFakeClient({
      ...RESPONSE,
      incoming: [],
      outgoing: [],
      pending: true,
    });
    const result = await pageBacklinksTool.run(client, { documentId: 'doc1234567' });
    expect(result.text).toContain('noch nicht erfasst');
  });

  it('is a read-only tool on both surfaces', () => {
    expect(pageBacklinksTool.mutating).toBe(false);
    expect([...pageBacklinksTool.surfaces].sort()).toEqual(['ai', 'mcp']);
  });
});

const RELATED_RESPONSE = {
  documentId: 'doc1234567',
  state: 'ready',
  related: [
    {
      document: {
        id: 'rel1234567',
        title: 'Kalender-Plan',
        type: 'PAGE',
        icon: null,
        iconColor: null,
        archivedAt: null,
      },
      path: [{ id: 'par1234567', title: 'Projekte' }],
      snippet: 'eXocortex führt, Remotes dürfen anlegen.',
      snippetAttachmentTrust: null,
      similarity: 0.7123,
      linked: false,
    },
    {
      document: {
        id: 'rel7654321',
        title: 'Erinnerungen',
        type: 'PAGE',
        icon: null,
        iconColor: null,
        archivedAt: null,
      },
      path: [],
      snippet: '',
      snippetAttachmentTrust: null,
      similarity: 0.51,
      linked: true,
    },
  ],
};

describe('pageRelatedTool', () => {
  it('reads the related endpoint and renders similarity, path and link state', async () => {
    const { client, calls } = createFakeClient(RELATED_RESPONSE);

    const result = await pageRelatedTool.run(client, { documentId: 'doc1234567' });

    expect(calls).toEqual([{ method: 'GET', path: '/api/documents/doc1234567/related' }]);
    expect(result.text).toContain('Verwandte Seiten (2)');
    expect(result.text).toContain('Kalender-Plan (id: rel1234567, Ähnlichkeit 0.71)');
    expect(result.text).toContain('Pfad: Projekte');
    expect(result.text).toContain('bereits verlinkt');
  });

  it('tells the three silences apart', async () => {
    const empty = createFakeClient({ ...RELATED_RESPONSE, related: [] });
    expect((await pageRelatedTool.run(empty.client, { documentId: 'doc1234567' })).text).toContain(
      'ähnelt dieser Seite deutlich genug',
    );

    const pending = createFakeClient({ ...RELATED_RESPONSE, state: 'pending', related: [] });
    expect(
      (await pageRelatedTool.run(pending.client, { documentId: 'doc1234567' })).text,
    ).toContain('noch nicht für die semantische Suche erfasst');

    const disabled = createFakeClient({ ...RELATED_RESPONSE, state: 'disabled', related: [] });
    expect(
      (await pageRelatedTool.run(disabled.client, { documentId: 'doc1234567' })).text,
    ).toContain('semantische Suche ist abgeschaltet');
  });

  it('is a read-only tool on both surfaces', () => {
    expect(pageRelatedTool.mutating).toBe(false);
    expect([...pageRelatedTool.surfaces].sort()).toEqual(['ai', 'mcp']);
  });
});

describe('knowledgeMapActivityTool (issue #191)', () => {
  const activity = {
    workspaceId: 'ws12345678',
    since: '2026-12-11T12:00:00.000Z',
    until: '2026-12-12T12:00:00.000Z',
    events: [
      {
        documentId: 'doc1234567',
        kind: 'read',
        actor: 'assistant',
        at: '2026-12-12T10:00:00.000Z',
      },
      { documentId: 'doc1234567', kind: 'write', actor: 'person', at: '2026-12-12T11:00:00.000Z' },
      { documentId: 'doc7654321', kind: 'created', actor: 'agent', at: '2026-12-12T11:30:00.000Z' },
    ],
    truncated: false,
  };

  it('asks for the window it was given and counts what happened', async () => {
    const { client, calls } = createFakeClient(activity);
    const result = await knowledgeMapActivityTool.run(client, {
      workspaceId: 'ws12345678',
      hours: 6,
    });
    expect(calls).toEqual([
      { method: 'GET', path: '/api/workspaces/ws12345678/map/activity', query: { hours: 6 } },
    ]);
    expect(result.text).toContain('3 Zugriffe');
    expect(result.text).toContain('1 gelesen, 1 geschrieben, 1 neu angelegt');
    expect(result.text).toContain('Menschen 1, eingebaute KI 1, externe Agenten 1');
    expect(result.text).toContain('- doc1234567: 2×');
  });

  it('says so when nothing happened', async () => {
    const { client } = createFakeClient({ ...activity, events: [] });
    const result = await knowledgeMapActivityTool.run(client, { workspaceId: 'ws12345678' });
    expect(result.text).toContain('nichts geschehen');
  });
});
