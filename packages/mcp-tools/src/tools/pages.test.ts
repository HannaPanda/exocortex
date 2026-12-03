import { describe, expect, it } from 'vitest';

import { type DocumentTreeNode, type TrashEntry } from '@exocortex/contracts';

import { type ExocortexApiClient, ExocortexApiError } from '../client.js';
import { ToolInputValidationError } from '../tool.js';

import { pageArchiveTool, pageDeleteTool, pageTrashTool } from './page-lifecycle.js';
import { formatPageLink } from './page-render.js';
import {
  pageCreateTool,
  pageGenerateCoverTool,
  pageIconSuggestTool,
  pageReadTool,
  pageRenameTool,
  pageResolveLinkTool,
  pageSetCoverTool,
  pageTreeTool,
  pageWriteTool,
} from './pages.js';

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

describe('pageReadTool', () => {
  it('asks the export route for a budget, so a huge page cannot answer with itself', async () => {
    const { client, calls } = createFakeClient({
      documentId: 'doc123456',
      filename: 'doc.md',
      yjsUpdatedAt: '2026-09-21T12:00:00.000Z',
      view: 'content',
      chars: 12,
      map: null,
      markdown: 'Kurze Seite.',
      path: [],
      children: [],
    });

    await pageReadTool.run(client, { documentId: 'doc123456' });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'GET',
        path: '/api/documents/doc123456/export/markdown',
        body: undefined,
        query: { maxChars: '10000', maxEntries: '40' },
      },
    ]);
  });

  it('renders the map of a page too large to answer with, never a prefix of it', async () => {
    // The failure this pins (issue #118): a page whose tail was cut off came
    // back as its first 30,000 characters plus "gekürzt", and the model spent
    // twenty calls hunting for a section that sat past the cut. A map names
    // every part and fits in thirty lines whatever the page weighs.
    const { client } = createFakeClient({
      documentId: 'doc123456',
      filename: 'gesundheit.md',
      yjsUpdatedAt: '2026-09-21T12:00:00.000Z',
      view: 'map',
      chars: 36_257,
      map: {
        mode: 'sections',
        totalChars: 36_257,
        totalBlocks: 292,
        coarsened: false,
        entries: [
          {
            kind: 'section',
            fromBlockId: 'abc12345',
            toBlockId: null,
            level: 2,
            title: 'Tumorambulanz Klinikum Dortmund',
            chars: 2_480,
            blocks: 9,
            location: null,
          },
        ],
      },
      markdown: '',
      path: [],
      children: [],
    });

    const result = await pageReadTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain('Tumorambulanz Klinikum Dortmund');
    expect(result.text).toContain('^abc12345');
    expect(result.text).toContain('36.257 Zeichen');
    expect(result.text).toContain('exo_page_block_read');
    expect(result.text).not.toContain('gekürzt');
    expect((result.data as { fullLength: number }).fullLength).toBe(36_257);
  });

  it('names the child pages, which the Markdown itself never mentions', async () => {
    // The failure this pins: a section page whose body lists its topics as
    // prose reads as complete, so a caller that only gets the body treats the
    // prose as the structure and never learns about the real subpages.
    const { client } = createFakeClient({
      documentId: 'doc123456',
      filename: 'kreativ.md',
      yjsUpdatedAt: '2026-09-21T12:00:00.000Z',
      view: 'content',
      chars: 45,
      map: null,
      markdown: '# Kreativ\n\nBereiche: DIY, Audio, Rezepte.',
      path: [{ id: 'root1234567', title: 'Second Brain' }],
      children: [
        {
          id: 'child1234567',
          workspaceId: 'ws1234567',
          parentId: 'doc123456',
          type: 'PAGE' as const,
          title: 'Triple Chocolate Cookies',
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
        },
      ],
    });

    const result = await pageReadTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain('Pfad: Second Brain');
    expect(result.text).toContain('Unterseiten (1):');
    expect(result.text).toContain('- Triple Chocolate Cookies (id: child1234567, type: PAGE)');
    expect(result.text).toContain('Bereiche: DIY, Audio, Rezepte.');
  });
});

describe('pageCreateTool', () => {
  const summary = (icon: string | null, iconColor: string | null) => ({
    id: 'doc123456',
    workspaceId: 'ws1234567',
    parentId: null,
    type: 'PAGE' as const,
    title: 'Test',
    icon,
    iconColor,
    overviewMode: 'off',
    layout: 'narrow' as const,
    coverAttachmentId: null,
    coverPosition: 50,
    coverPreset: null,
    orderKey: 'a0',
    createdById: 'user1234',
    updatedById: 'user1234',
    createdAt: '2026-08-14T00:00:00.000Z',
    updatedAt: '2026-08-14T00:00:00.000Z',
    archivedAt: null,
  });

  it('carries the icon into the import path, where it used to be dropped', async () => {
    // The failure this pins: with `markdown` the call goes through the import
    // endpoint, whose body once had no icon field at all. The page appeared,
    // the call reported success, and the symbol was silently gone.
    const { client, calls } = createFakeClient({
      document: summary('lucide:cpu', 'purple'),
      warnings: [],
    });

    const result = await pageCreateTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Test',
      icon: 'lucide:cpu',
      iconColor: 'purple',
      markdown: '# Test\n\nInhalt',
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/workspaces/ws1234567/import/markdown',
        body: {
          markdown: '# Test\n\nInhalt',
          parentId: undefined,
          title: 'Test',
          icon: 'lucide:cpu',
          iconColor: 'purple',
        },
        query: undefined,
      },
      // The filing hint: after a page is created, the tool looks at what sits
      // under the parent it was filed into, so a caller that picked a level
      // too high is told which sections are below it.
      {
        kind: 'request',
        method: 'GET',
        path: '/api/workspaces/ws1234567/documents/tree',
        body: undefined,
        query: { depth: 2, rows: 'count' },
      },
    ]);
    expect(result.text).toContain('Test');
  });

  it('reads out what the import warned about', async () => {
    // Issue #117: a page created with a picture on another server is created,
    // and the picture never shows. The import says so; the tool has to pass
    // that on, or the agent reports success and the page stays broken.
    const { client } = createFakeClient({
      document: summary(null, null),
      warnings: ['Diese Seite verweist auf eine Datei auf einem fremden Server'],
    });

    const result = await pageCreateTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Test',
      markdown: '![Schild](https://elsewhere.example/schild.jpg)',
    });

    expect(result.text).toContain('Warnungen: Diese Seite verweist auf eine Datei');
  });

  it('still posts to the documents endpoint without markdown', async () => {
    const { client, calls } = createFakeClient(summary('lucide:cpu', 'purple'));

    const result = await pageCreateTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Test',
      icon: 'lucide:cpu',
      iconColor: 'purple',
    });

    // The link the answer takes over (issue #310).
    expect(result.text).toContain('[Test](/arbeitsbereich/ws1234567/seite/doc123456)');
    expect(calls[0]?.path).toBe('/api/workspaces/ws1234567/documents');
    expect(calls[0]?.body).toMatchObject({
      icon: 'lucide:cpu',
      iconColor: 'purple',
      type: 'PAGE',
    });
  });

  it('refuses a database instead of quietly making a page of it', async () => {
    // The failure this pins: `type: 'COLLECTION'` together with `markdown` went
    // through the import endpoint, which hardcodes `PAGE`. The call reported
    // success and the database was an ordinary page. Dropping the field would
    // have kept the silence -- zod strips what it does not know -- so the
    // schema refuses the key and the caller is sent to `exo_database_create`.
    const { client, calls } = createFakeClient({ document: summary(null, null) });

    await expect(
      pageCreateTool.run(client, {
        workspaceId: 'ws1234567',
        title: 'Aufgaben',
        type: 'COLLECTION',
        markdown: '# Aufgaben',
      }),
    ).rejects.toThrow(ToolInputValidationError);
    expect(calls).toEqual([]);
  });

  it('refuses an invented field instead of creating an empty page', async () => {
    // Same silence, other key: a model that sends the content as `content`
    // used to get a page with nothing in it and a success message.
    const { client, calls } = createFakeClient(summary(null, null));

    await expect(
      pageCreateTool.run(client, {
        workspaceId: 'ws1234567',
        title: 'Test',
        content: '# Test\n\nInhalt',
      }),
    ).rejects.toThrow(ToolInputValidationError);
    expect(calls).toEqual([]);
  });
});

describe('pageWriteTool', () => {
  it('posts markdown to the content endpoint with the declared target', async () => {
    const { client, calls } = createFakeClient({
      documentId: 'doc123456',
      snapshotId: 'snap12345',
      yjsUpdatedAt: new Date().toISOString(),
      schemaVersion: 1,
      byteSize: 42,
      appliedToLiveSession: false,
      warnings: [],
    });

    const input = { documentId: 'doc123456', markdown: 'Hallo Welt', mode: 'replace' as const };
    const result = await pageWriteTool.run(client, input);

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/documents/doc123456/content',
        body: { markdown: 'Hallo Welt', mode: 'replace' },
      },
    ]);
    expect(pageWriteTool.targetOf(input)).toBe('document:doc123456');
    expect(result.text).toContain('snap12345');
    // An answer without workspace and title (an older API) names no link.
    expect(result.text).not.toContain('/arbeitsbereich/');
  });

  it('hands back the page as a ready link for the answer (issue #310)', async () => {
    const { client } = createFakeClient({
      documentId: 'doc123456',
      workspaceId: 'ws1234567',
      title: 'Reiseplan [Entwurf]',
      snapshotId: 'snap12345',
      yjsUpdatedAt: new Date().toISOString(),
      schemaVersion: 1,
      byteSize: 42,
      appliedToLiveSession: false,
      warnings: [],
    });

    const result = await pageWriteTool.run(client, {
      documentId: 'doc123456',
      markdown: 'Hallo',
      mode: 'append',
    });

    expect(result.text).toContain(
      '[Reiseplan \\[Entwurf\\]](/arbeitsbereich/ws1234567/seite/doc123456)',
    );
  });
});

describe('formatPageLink', () => {
  it('links a project to its own screen and names an untitled page', () => {
    expect(formatPageLink({ id: 'doc123456', workspaceId: 'ws1234567', title: '' })).toBe(
      '[Unbenannte Seite](/arbeitsbereich/ws1234567/seite/doc123456)',
    );
    expect(
      formatPageLink({
        id: 'doc123456',
        workspaceId: 'ws1234567',
        title: 'Arbeit',
        type: 'PROJECT',
      }),
    ).toBe('[Arbeit](/arbeitsbereich/ws1234567/projekt/doc123456)');
  });
});

describe('pageArchiveTool', () => {
  const archived = (id: string, title: string) => ({
    id,
    workspaceId: 'ws1234567',
    parentId: null,
    type: 'PAGE' as const,
    title,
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
    archivedAt: new Date().toISOString(),
  });

  it('posts to the archive endpoint', async () => {
    const { client, calls } = createFakeClient({
      ...archived('doc123456', 'Archivierte Seite'),
      archivedDescendants: [],
    });

    const result = await pageArchiveTool.run(client, { documentId: 'doc123456' });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/documents/doc123456/archive',
        body: undefined,
      },
    ]);
    expect(result.text).toContain('Archivierte Seite');
    // The interface's word and the API's, so the run reports what happened (#217).
    expect(result.text).toContain('in den Papierkorb gelegt (archiviert)');
  });

  it('names the subpages that went into the trash along with it', async () => {
    // The failure this pins: archiving a section reported one page while it
    // moved eight, so nobody noticed four recipes had gone with it.
    const { client } = createFakeClient({
      ...archived('doc123456', 'Rezepte'),
      archivedDescendants: [
        archived('child1111111', 'Macadamia-Cookies'),
        archived('child2222222', 'Erdbeer-Tiramisu'),
      ],
    });

    const result = await pageArchiveTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain('Mit archiviert wurden 2 Unterseite(n)');
    expect(result.text).toContain('- Macadamia-Cookies (id: child1111111, type: PAGE)');
    expect(result.text).toContain('- Erdbeer-Tiramisu (id: child2222222, type: PAGE)');
    expect(result.text).toContain('exo_page_restore');
  });
});

describe('pageSetCoverTool', () => {
  const summary = {
    id: 'doc123456',
    workspaceId: 'ws1234567',
    parentId: null,
    type: 'PAGE' as const,
    title: 'Seite mit Bild',
    icon: null,
    iconColor: null,
    overviewMode: 'off',
    layout: 'narrow' as const,
    coverAttachmentId: 'att1234567',
    coverPosition: 20,
    coverPreset: null,
    orderKey: 'a0',
    createdById: 'user1234',
    updatedById: 'user1234',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    archivedAt: null,
  };

  it('patches the page with the attachment and the crop', async () => {
    const { client, calls } = createFakeClient(summary);

    const result = await pageSetCoverTool.run(client, {
      documentId: 'doc123456',
      attachmentId: 'att1234567',
      position: 20,
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'PATCH',
        path: '/api/documents/doc123456',
        body: { coverAttachmentId: 'att1234567', coverPosition: 20 },
      },
    ]);
    expect(result.text).toContain('Titelbild gesetzt');
  });

  it('removes the cover without touching the crop', async () => {
    const { client, calls } = createFakeClient({
      ...summary,
      coverAttachmentId: null,
      coverPosition: 50,
      coverPreset: null,
    });

    const result = await pageSetCoverTool.run(client, {
      documentId: 'doc123456',
      attachmentId: null,
      position: 20,
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'PATCH',
        path: '/api/documents/doc123456',
        body: { coverAttachmentId: null },
      },
    ]);
    expect(result.text).toContain('Titelbild entfernt');
  });

  it('sets a cover from the gallery without naming a picture (issue #335)', async () => {
    const { client, calls } = createFakeClient({
      ...summary,
      coverAttachmentId: null,
      coverPreset: 'lagoon',
    });

    const result = await pageSetCoverTool.run(client, {
      documentId: 'doc123456',
      preset: 'lagoon',
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'PATCH',
        path: '/api/documents/doc123456',
        body: { coverPreset: 'lagoon' },
      },
    ]);
    expect(result.text).toContain('Galerie (lagoon)');
  });

  it('refuses a picture and a gallery cover at once, and neither', async () => {
    const { client } = createFakeClient(summary);
    await expect(
      pageSetCoverTool.run(client, {
        documentId: 'doc123456',
        attachmentId: 'att1234567',
        preset: 'dusk',
      }),
    ).rejects.toThrow();
    await expect(pageSetCoverTool.run(client, { documentId: 'doc123456' })).rejects.toThrow();
  });
});

describe('pageResolveLinkTool', () => {
  it('reports when no page has that title', async () => {
    const { client, calls } = createFakeClient({
      title: 'Nirgendwo',
      matches: [],
      resolvedBy: 'none',
    });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Nirgendwo',
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'GET',
        path: '/api/workspaces/ws1234567/documents/resolve',
        query: { title: 'Nirgendwo', includeArchived: true, limit: 10 },
      },
    ]);
    expect(result.text).toBe('Keine Seite mit dem Titel "Nirgendwo".');
  });

  it('reports a single match without a path', async () => {
    const { client, calls } = createFakeClient({
      title: 'Ziel',
      resolvedBy: 'title',
      matches: [
        {
          id: 'doc123456',
          workspaceId: 'ws1234567',
          type: 'PAGE',
          title: 'Ziel',
          icon: null,
          iconColor: null,
          archivedAt: null,
          path: [],
        },
      ],
    });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Ziel',
    });

    expect((calls[0] as { query: unknown }).query).toEqual({
      title: 'Ziel',
      includeArchived: true,
      limit: 10,
    });
    expect(result.text).toBe('Ziel (id: doc123456)');
  });

  it('reports every match with its path when the title is ambiguous', async () => {
    const { client } = createFakeClient({
      title: 'Doppelt',
      resolvedBy: 'title',
      matches: [
        {
          id: 'doc1111111',
          workspaceId: 'ws1234567',
          type: 'PAGE',
          title: 'Doppelt',
          icon: null,
          iconColor: null,
          archivedAt: null,
          path: [{ id: 'parent1234', title: 'Elternseite' }],
        },
        {
          id: 'doc2222222',
          workspaceId: 'ws1234567',
          type: 'PAGE',
          title: 'Doppelt',
          icon: null,
          iconColor: null,
          archivedAt: '2026-01-01T00:00:00.000Z',
          path: [],
        },
      ],
    });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      title: 'Doppelt',
    });

    expect(result.text).toBe(
      'Doppelt (id: doc1111111, Pfad: Elternseite)\nDoppelt (id: doc2222222, archiviert)',
    );
  });

  it('resolves by identity, so a renamed target still answers', async () => {
    const { client, calls } = createFakeClient({
      title: 'Neuer Name',
      resolvedBy: 'id',
      matches: [
        {
          id: 'doc123456',
          workspaceId: 'ws1234567',
          type: 'PAGE',
          title: 'Neuer Name',
          icon: null,
          iconColor: null,
          archivedAt: null,
          path: [],
        },
      ],
    });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      documentId: 'doc123456',
      title: 'Alter Name',
    });

    expect((calls[0] as { query: unknown }).query).toEqual({
      documentId: 'doc123456',
      title: 'Alter Name',
      includeArchived: true,
      limit: 10,
    });
    expect(result.text).toBe('Neuer Name (id: doc123456)');
  });

  it('says so when the identity is gone and the title had to stand in', async () => {
    const { client } = createFakeClient({
      title: 'Ziel',
      resolvedBy: 'title',
      matches: [
        {
          id: 'doc999999',
          workspaceId: 'ws1234567',
          type: 'PAGE',
          title: 'Ziel',
          icon: null,
          iconColor: null,
          archivedAt: null,
          path: [],
        },
      ],
    });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      documentId: 'doc123456',
      title: 'Ziel',
    });

    expect(result.text).toContain('Über den Titel aufgelöst');
  });

  it('reports an unresolved reference when neither identity nor title answers', async () => {
    const { client } = createFakeClient({ title: 'Weg', matches: [], resolvedBy: 'none' });

    const result = await pageResolveLinkTool.run(client, {
      workspaceId: 'ws1234567',
      documentId: 'doc123456',
      title: 'Weg',
    });

    expect(result.text).toContain('unaufgelöst');
  });
});

describe('pageGenerateCoverTool', () => {
  it('asks the API to draw one and reports that it is not finished yet', async () => {
    const { client, calls } = createFakeClient({ status: 'pending', documentId: 'doc123456' });

    const result = await pageGenerateCoverTool.run(client, {
      documentId: 'doc123456',
      prompt: 'Berge im Morgennebel',
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/documents/doc123456/cover/generate',
        body: { prompt: 'Berge im Morgennebel', pageContext: false },
      },
    ]);
    expect(result.text).toContain('wird erzeugt');
  });

  it('draws from the page alone and says what of it went to the model (#224)', async () => {
    const { client, calls } = createFakeClient({
      status: 'pending',
      documentId: 'doc123456',
      pageContext: { title: 'Setup', topics: ['Linux', 'bash'], source: 'summary' },
    });

    const result = await pageGenerateCoverTool.run(client, {
      documentId: 'doc123456',
      pageContext: true,
    });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/documents/doc123456/cover/generate',
        body: { prompt: '', pageContext: true },
      },
    ]);
    expect(result.text).toContain(
      'Aus der Seite gingen mit: der Titel, die Hauptthemen Linux, bash und ihre Zusammenfassung.',
    );
  });

  it('refuses a prompt too short to mean anything', async () => {
    const { client, calls } = createFakeClient({ status: 'pending', documentId: 'doc123456' });

    await expect(
      pageGenerateCoverTool.run(client, { documentId: 'doc123456', prompt: 'x' }),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('pageIconSuggestTool', () => {
  it('asks the API for symbols and lists them (#351)', async () => {
    const { client, calls } = createFakeClient({
      documentId: 'doc123456',
      suggestion: { outcome: 'suggested', icons: ['🚀', 'lucide:rocket'] },
    });

    const result = await pageIconSuggestTool.run(client, { documentId: 'doc123456' });

    expect(calls).toEqual([
      {
        kind: 'request',
        method: 'POST',
        path: '/api/documents/doc123456/icon/suggestions',
        body: undefined,
      },
    ]);
    expect(result.text).toContain('🚀 lucide:rocket');
  });

  it('says why nothing came back', async () => {
    const { client } = createFakeClient({
      documentId: 'doc123456',
      suggestion: { outcome: 'failed', reason: 'ai_unavailable' },
    });

    const result = await pageIconSuggestTool.run(client, { documentId: 'doc123456' });

    expect(result.text).toContain('Kein Vorschlag');
  });
});

describe('pageTreeTool', () => {
  function node(id: string, title: string, children: DocumentTreeNode[] = []): DocumentTreeNode {
    return {
      id,
      workspaceId: 'm19i6551nw1eafb88aoisg6x',
      parentId: null,
      type: 'PAGE',
      title,
      icon: null,
      iconColor: null,
      overviewMode: 'off',
      layout: 'narrow',
      coverAttachmentId: null,
      coverPosition: 50,
      coverPreset: null,
      orderKey: 'V',
      createdById: 'uuuuuuuu1111uuuu',
      updatedById: 'uuuuuuuu1111uuuu',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
      archivedAt: null,
      children,
    };
  }

  /** A tree response with the bookkeeping fields filled in from the nodes. */
  function treeResponse(
    nodes: DocumentTreeNode[],
    archived: DocumentTreeNode[] = [],
    path: { id: string; title: string }[] = [],
  ) {
    const count = (list: DocumentTreeNode[]): number =>
      list.reduce((sum, entry) => sum + 1 + count(entry.children), 0);
    return { nodes, archived, path, totalCount: count(nodes) };
  }

  it('puts the pages in the text, not only in the structured payload', async () => {
    // The regression this pins: the tool used to answer "3 Wurzelseiten, 1
    // archivierte Seiten" and leave the pages themselves in `data`. A client
    // that reads the text content -- ChatGPT does -- learned nothing from it
    // and started guessing which workspace to write into.
    const { client } = createFakeClient(
      treeResponse([
        node('aaaaaaaa1111aaaa', 'Projekte', [node('bbbbbbbb2222bbbb', 'Kalender')]),
        node('cccccccc3333cccc', 'Notizen'),
      ]),
    );

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text).toContain('- Projekte (id: aaaaaaaa1111aaaa, type: PAGE)');
    expect(result.text).toContain('  - Kalender (id: bbbbbbbb2222bbbb, type: PAGE)');
    expect(result.text).toContain('- Notizen (id: cccccccc3333cccc, type: PAGE)');
  });

  it('names the archived pages instead of only counting them', async () => {
    // A caller that just archived something, or that is looking for a page it
    // cannot find in the tree, cannot learn anything from a bare number.
    const { client } = createFakeClient(
      treeResponse(
        [node('aaaaaaaa1111aaaa', 'Projekte')],
        [{ ...node('zzzzzzzz9999zzzz', 'Alter Kram'), archivedAt: '2026-08-01T00:00:00.000Z' }],
      ),
    );

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text).toContain('1 archivierte Seite(n)');
    expect(result.text).toContain('- Alter Kram (id: zzzzzzzz9999zzzz, type: PAGE)');
  });

  it('answers a branch with its path and offers no truncation note when it fits', async () => {
    const { client, calls } = createFakeClient(
      treeResponse(
        [node('bbbbbbbb2222bbbb', 'Kalender')],
        [],
        [{ id: 'aaaaaaaa1111aaaa', title: 'Projekte' }],
      ),
    );

    const result = await pageTreeTool.run(client, {
      workspaceId: 'm19i6551nw1eafb88aoisg6x',
      parentId: 'aaaaaaaa1111aaaa',
    });

    expect((calls[0] as { query: unknown }).query).toEqual({
      parentId: 'aaaaaaaa1111aaaa',
      rows: 'count',
    });
    expect(result.text).toContain('Zweig unter: Projekte');
    expect(result.text).toContain('- Kalender (id: bbbbbbbb2222bbbb, type: PAGE)');
    expect(result.text).not.toContain('gekürzt');
  });

  it('counts the rows of a database instead of listing them, unless asked (issue #221)', async () => {
    const { client, calls } = createFakeClient(
      treeResponse([
        { ...node('aaaaaaaa1111aaaa', 'Mahlzeiten'), type: 'COLLECTION', rowCount: 10_000 },
      ]),
    );

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });
    expect((calls[0] as { query: unknown }).query).toEqual({ rows: 'count' });
    expect(result.text).toContain(
      '- Mahlzeiten (id: aaaaaaaa1111aaaa, type: COLLECTION, 10000 Zeile(n))',
    );

    await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x', rows: 'include' });
    expect((calls[1] as { query: unknown }).query).toEqual({ rows: 'include' });
  });

  it('says a branch is empty rather than saying the workspace is', async () => {
    const { client } = createFakeClient(
      treeResponse([], [], [{ id: 'aaaaaaaa1111aaaa', title: 'Projekte' }]),
    );

    const result = await pageTreeTool.run(client, {
      workspaceId: 'm19i6551nw1eafb88aoisg6x',
      parentId: 'aaaaaaaa1111aaaa',
    });

    expect(result.text).toContain('Keine Unterseiten.');
    expect(result.text).not.toContain('Keine Seiten vorhanden.');
  });

  it('keeps every root section visible and shares the rest of the budget out', async () => {
    // The failure this guards against: spending the whole budget inside the
    // first section, so a reader looking for the last one concludes it is not
    // there. 20 sections of 30 children each is 620 pages for a 300-line cap.
    const roots = Array.from({ length: 20 }, (_, i) =>
      node(
        `rrrrrrrr${String(i).padStart(4, '0')}`,
        `Abschnitt ${String(i)}`,
        Array.from({ length: 30 }, (_, j) =>
          node(
            `cccccccc${String(i).padStart(2, '0')}${String(j).padStart(2, '0')}`,
            `Kind ${String(i)}-${String(j)}`,
          ),
        ),
      ),
    );
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    // Every section is named, the last one included ...
    expect(result.text).toContain('- Abschnitt 0 (');
    expect(result.text).toContain('- Abschnitt 19 (');
    // ... and the 280 remaining lines are split 14 apiece rather than being
    // eaten by the first section.
    expect(result.text).toContain('  - Kind 0-13 (');
    expect(result.text).not.toContain('  - Kind 0-14 (');
    expect(result.text).toContain('  - Kind 19-13 (');
    expect(result.text).toContain('… 320 von 620 Seite(n) hier nicht angezeigt (gekürzt)');
    // The advice names the parents it is talking about, so it is an
    // instruction a caller can actually follow.
    expect(result.text).toContain('Abschnitt 0 (parentId: rrrrrrrr0000, 16)');
  });

  it('lets a small section hand its unused share to a large one', async () => {
    const roots = [
      node('rrrrrrrr0000', 'Klein', [node('cccccccc0000', 'Einziges Kind')]),
      node(
        'rrrrrrrr0001',
        'Gross',
        Array.from({ length: 400 }, (_, j) =>
          node(`cccccccc1${String(j).padStart(3, '0')}`, `Kind ${String(j)}`),
        ),
      ),
    ];
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    // Klein wants 1 of its 149, so Gross gets 297 instead of 149.
    expect(result.text).toContain('  - Einziges Kind (');
    expect(result.text).toContain('  - Kind 296 (');
    expect(result.text).not.toContain('  - Kind 297 (');
  });

  it('spends a section share on the nearest pages, not the deepest branch', async () => {
    const deep = node('ddddddddaaaa', 'Tief', [
      node('ddddddddbbbb', 'Ebene 1', [
        node('ddddddddcccc', 'Ebene 2', [node('dddddddddddd', 'Ebene 3')]),
      ]),
    ]);
    const wide = node(
      'wwwwwwwwaaaa',
      'Breit',
      Array.from({ length: 600 }, (_, j) =>
        node(`wwwwwwww${String(j).padStart(4, '0')}`, `Breit ${String(j)}`),
      ),
    );
    const { client } = createFakeClient(treeResponse([deep, wide]));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    // Tief needs only 3 lines and gets all of them; Breit spends its share on
    // its own direct children rather than descending anywhere.
    expect(result.text).toContain('      - Ebene 3 (');
    expect(result.text).toContain('  - Breit 0 (');
  });

  it('shows part of the root level rather than nothing when even that overflows', async () => {
    const roots = Array.from({ length: 400 }, (_, i) =>
      node(`rrrrrrrr${String(i).padStart(4, '0')}`, `Abschnitt ${String(i)}`),
    );
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text).toContain('- Abschnitt 0 (');
    expect(result.text).toContain('- Abschnitt 299 (');
    expect(result.text).not.toContain('- Abschnitt 300 (');
    expect(result.text).toContain('… 100 von 400 Seite(n) hier nicht angezeigt');
  });

  it('puts the truncation notice before the list, not after it', async () => {
    // A reader that stops partway through 300 lines of tree never reaches a
    // footer. ChatGPT read a capped whole-workspace tree three times, never
    // passed parentId, and reported that the pages did not exist.
    const roots = Array.from({ length: 20 }, (_, i) =>
      node(
        `rrrrrrrr${String(i).padStart(4, '0')}`,
        `Abschnitt ${String(i)}`,
        Array.from({ length: 30 }, (_, j) =>
          node(
            `cccccccc${String(i).padStart(2, '0')}${String(j).padStart(2, '0')}`,
            `Kind ${String(i)}-${String(j)}`,
          ),
        ),
      ),
    );
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text.indexOf('gekürzt')).toBeLessThan(result.text.indexOf('- Abschnitt 0 ('));
  });

  it('carries the truncation notice in the structured payload too', async () => {
    // The half ChatGPT's connector renders. Without this the structured answer
    // looks complete: a tree, a totalCount, and nothing saying the rendered
    // list was capped.
    const roots = Array.from({ length: 20 }, (_, i) =>
      node(
        `rrrrrrrr${String(i).padStart(4, '0')}`,
        `Abschnitt ${String(i)}`,
        Array.from({ length: 30 }, (_, j) =>
          node(
            `cccccccc${String(i).padStart(2, '0')}${String(j).padStart(2, '0')}`,
            `Kind ${String(i)}-${String(j)}`,
          ),
        ),
      ),
    );
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });
    const { truncation } = result.data as {
      truncation: {
        omitted: number;
        shown: number;
        totalCount: number;
        hint: string;
        sections: { id: string }[];
      };
    };

    expect(truncation.omitted).toBe(320);
    expect(truncation.shown).toBe(300);
    expect(truncation.totalCount).toBe(620);
    expect(truncation.hint).toContain('parentId');
    // Every section that lost lines, so the caller can ask about any of them,
    // not only the five the text has room to name.
    expect(truncation.sections).toHaveLength(20);
    expect(truncation.sections[0]?.id).toBe('rrrrrrrr0000');
  });

  it('says nothing about truncation when nothing was cut', async () => {
    const { client } = createFakeClient(treeResponse([node('aaaaaaaa1111aaaa', 'Projekte')]));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.data).not.toHaveProperty('truncation');
  });

  it('caps the structured payload to the pages the text names', async () => {
    // What made ChatGPT's connector refuse the tree: the text was capped at 300
    // lines and 26 KB, the structured half shipped all 737 pages at 400 KB, and
    // the connector reads the structured half.
    const roots = Array.from({ length: 20 }, (_, i) =>
      node(
        `rrrrrrrr${String(i).padStart(4, '0')}`,
        `Abschnitt ${String(i)}`,
        Array.from({ length: 30 }, (_, j) =>
          node(
            `cccccccc${String(i).padStart(2, '0')}${String(j).padStart(2, '0')}`,
            `Kind ${String(i)}-${String(j)}`,
          ),
        ),
      ),
    );
    const { client } = createFakeClient(treeResponse(roots));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });
    const { nodes, totalCount } = result.data as {
      nodes: { id: string; children: unknown[] }[];
      totalCount: number;
    };
    const count = (list: { children: unknown[] }[]): number =>
      list.reduce((sum, entry) => sum + 1 + count(entry.children as { children: unknown[] }[]), 0);

    expect(count(nodes)).toBe(300);
    // The count of everything still travels, so the caller can tell that what
    // it holds is a part and how large a part it is.
    expect(totalCount).toBe(620);
    // The same 14 children per section the text shows, not the other 16.
    expect(nodes[0]?.children).toHaveLength(14);
  });

  it('carries the fields a rendered line carries and no others', async () => {
    // A cover position and an order key are of no use to a reader deciding
    // where a page belongs, and sixteen fields per page is what turned a 26 KB
    // answer into a 400 KB one.
    const { client } = createFakeClient(
      treeResponse([node('aaaaaaaa1111aaaa', 'Projekte', [node('bbbbbbbb2222bbbb', 'Kalender')])]),
    );

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });
    const { nodes } = result.data as { nodes: Record<string, unknown>[] };

    expect(Object.keys(nodes[0] ?? {}).sort()).toEqual(['children', 'id', 'title', 'type']);
    expect(nodes[0]).toMatchObject({ id: 'aaaaaaaa1111aaaa', title: 'Projekte', type: 'PAGE' });
    expect(nodes[0]?.children).toEqual([
      { id: 'bbbbbbbb2222bbbb', title: 'Kalender', type: 'PAGE', children: [] },
    ]);
  });

  it('caps the archived pages in the structured payload and keeps their count', async () => {
    const archived = Array.from({ length: 60 }, (_, i) => ({
      ...node(`zzzzzzzz${String(i).padStart(4, '0')}`, `Alt ${String(i)}`),
      archivedAt: '2026-08-01T00:00:00.000Z',
    }));
    const { client } = createFakeClient(
      treeResponse([node('aaaaaaaa1111aaaa', 'Projekte')], archived),
    );

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });
    const data = result.data as {
      archived: { id: string }[];
      archivedTotalCount: number;
    };

    expect(data.archived).toHaveLength(40);
    expect(data.archivedTotalCount).toBe(60);
  });

  it('has something to say about an empty workspace', async () => {
    const { client } = createFakeClient(treeResponse([]));

    const result = await pageTreeTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text).toBe('Keine Seiten vorhanden.');
  });
});

describe('pageTrashTool', () => {
  function trashEntry(
    id: string,
    title: string,
    options: {
      archivedAt?: string;
      reason?: 'direct' | 'cascade';
      children?: TrashEntry[];
    } = {},
  ): TrashEntry {
    const children = options.children ?? [];
    const countBelow = (list: TrashEntry[]): number =>
      list.reduce((sum, entry) => sum + 1 + entry.descendantCount, 0);
    return {
      id,
      workspaceId: 'm19i6551nw1eafb88aoisg6x',
      parentId: null,
      type: 'PAGE' as const,
      title,
      icon: null,
      iconColor: null,
      overviewMode: 'off',
      layout: 'narrow' as const,
      coverAttachmentId: null,
      coverPosition: 50,
      coverPreset: null,
      orderKey: 'V',
      createdById: 'uuuuuuuu1111uuuu',
      updatedById: 'uuuuuuuu1111uuuu',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
      archivedAt: options.archivedAt ?? '2026-08-11T19:22:36.000Z',
      reason: options.reason ?? 'direct',
      descendantCount: countBelow(children),
      children,
    };
  }

  it('renders the trash as a tree and says what came along', async () => {
    const entries = [
      trashEntry('aaaaaaaa1111aaaa', 'Dubletten', {
        children: [trashEntry('bbbbbbbb2222bbbb', 'Backen', { reason: 'cascade' })],
      }),
    ];
    const { client, calls } = createFakeClient({ entries, totalCount: 2 });

    const result = await pageTrashTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(calls[0]?.path).toBe('/api/workspaces/m19i6551nw1eafb88aoisg6x/trash');
    expect(result.text).toContain('2 archivierte Seite(n)');
    expect(result.text).toContain('Dubletten (id: aaaaaaaa1111aaaa');
    expect(result.text).toContain('1 archivierte Seite(n) darunter');
    // Indented, and named as what it is: a page nobody chose to throw away.
    expect(result.text).toContain('  - Backen (id: bbbbbbbb2222bbbb');
    expect(result.text).toContain('mit archiviert');
    expect(result.text).toContain('2026-08-11 19:22');
  });

  it('has something to say about an empty trash', async () => {
    const { client } = createFakeClient({ entries: [], totalCount: 0 });

    const result = await pageTrashTool.run(client, { workspaceId: 'm19i6551nw1eafb88aoisg6x' });

    expect(result.text).toBe('Der Papierkorb ist leer.');
  });
});

describe('pageDeleteTool', () => {
  function summary(id: string, title: string) {
    return {
      id,
      workspaceId: 'm19i6551nw1eafb88aoisg6x',
      parentId: null,
      type: 'PAGE' as const,
      title,
      icon: null,
      iconColor: null,
      overviewMode: 'off',
      layout: 'narrow' as const,
      coverAttachmentId: null,
      coverPosition: 50,
      coverPreset: null,
      orderKey: 'V',
      createdById: 'uuuuuuuu1111uuuu',
      updatedById: 'uuuuuuuu1111uuuu',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
      archivedAt: '2026-08-11T19:22:36.000Z',
    };
  }

  it('says how much a deletion takes with it before it is confirmed', async () => {
    const { client, calls } = createFakeClient({
      documentId: 'aaaaaaaa1111aaaa',
      title: 'Dubletten',
      documents: [summary('aaaaaaaa1111aaaa', 'Dubletten'), summary('bbbbbbbb2222bbbb', 'Backen')],
      descendantCount: 1,
      attachmentCount: 2,
      incomingLinkCount: 3,
    });

    const preview = await pageDeleteTool.previewOf(client, { documentId: 'aaaaaaaa1111aaaa' });

    expect(calls[0]?.path).toBe('/api/documents/aaaaaaaa1111aaaa/deletion-preview');
    expect(preview).toContain('2 Seite(n)');
    expect(preview).toContain('Backen');
    expect(preview).toContain('2 Anhang/Anhänge');
    expect(preview).toContain('3 Verweis(e)');
    expect(preview).toContain('nicht rückgängig');
  });

  /**
   * A preview is a courtesy, not a precondition. If it fails, the confirmation
   * still has to be offered -- refusing to ask would leave the caller unable to
   * delete anything at all.
   */
  it('answers with no preview rather than an error when the preview fails', async () => {
    const client: ExocortexApiClient = {
      async request() {
        throw new Error('preview endpoint down');
      },
      async upload() {
        throw new Error('not used');
      },
    };

    expect(await pageDeleteTool.previewOf(client, { documentId: 'aaaaaaaa1111aaaa' })).toBeNull();
  });

  it('deletes and reports what is gone', async () => {
    const { client, calls } = createFakeClient({
      deletedIds: ['aaaaaaaa1111aaaa', 'bbbbbbbb2222bbbb'],
      deletedCount: 2,
      attachmentCount: 1,
      unresolvedLinkCount: 4,
    });

    const result = await pageDeleteTool.run(client, { documentId: 'aaaaaaaa1111aaaa' });

    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/api/documents/aaaaaaaa1111aaaa' });
    expect(result.text).toContain('2 Seite(n) endgültig gelöscht');
    expect(result.text).toContain('4 Verweis(e) sind jetzt unaufgelöst');
  });
});

describe('pageReadTool and the page revision (issue #120)', () => {
  it('ends the answer with the revision a write has to send back', async () => {
    const { client } = createFakeClient({
      documentId: 'doc123456',
      yjsUpdatedAt: '2026-09-21T12:00:00.000Z',
      filename: 'doc.md',
      view: 'content',
      chars: 12,
      map: null,
      markdown: 'Kurze Seite.',
      path: [],
      children: [],
    });

    const result = await pageReadTool.run(client, { documentId: 'doc123456' });

    // The line reads as a revision and names the parameter, so the value
    // cannot be confused with the `updatedAt` in the frontmatter above it.
    expect(result.text).toContain('Revision dieser Seite: 2026-09-21T12:00:00.000Z');
    expect(result.text).toContain('expectedYjsUpdatedAt');
  });
});

/** Issue #276: a copied page address, as an agent is handed it. */
describe('exo_page_resolve_link with an address', () => {
  const NOW = '2026-11-28T12:00:00.000Z';
  const detail = {
    id: 'doc1111111',
    workspaceId: 'ws11111111',
    parentId: null,
    type: 'PAGE' as const,
    title: 'Projektplan',
    icon: null,
    iconColor: null,
    overviewMode: 'off',
    layout: 'narrow' as const,
    coverAttachmentId: null,
    coverPosition: 50,
    coverPreset: null,
    orderKey: 'a0',
    createdById: 'user111111',
    updatedById: 'user111111',
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    access: 'read' as const,
    breadcrumb: [],
    materializedAt: NOW,
    schemaVersion: 1,
    aiRuleMode: 'off' as const,
    aiRuleTrigger: null,
    aiRulePriority: 0,
    createdByName: 'Johanna',
    updatedByName: 'Johanna',
    parentType: null,
    rowCount: null,
    canShare: false,
    viaShare: true,
  };

  function clientAt(appUrl: string | undefined, answer: () => unknown) {
    const calls: string[] = [];
    const client: ExocortexApiClient = {
      ...(appUrl === undefined ? {} : { appUrl }),
      async request(input) {
        calls.push(input.path);
        return input.responseSchema.parse(answer());
      },
      upload() {
        throw new Error('no upload');
      },
    };
    return { client, calls };
  }

  it('reads the page the address names through the page route, as the caller', async () => {
    const { client, calls } = clientAt('https://exocortex.app', () => detail);
    const result = await pageResolveLinkTool.run(client, {
      address: 'https://exocortex.app/geteilt/doc1111111#abcd1234ef',
    });
    expect(calls).toEqual(['/api/documents/doc1111111']);
    expect(result.text).toContain('Projektplan (id: doc1111111, Arbeitsbereich: ws11111111');
    expect(result.text).toContain('mit dir geteilt');
    expect(result.text).toContain('abcd1234ef');
  });

  it('refuses an address of another site without asking anything', async () => {
    const { client, calls } = clientAt('https://exocortex.app', () => detail);
    const result = await pageResolveLinkTool.run(client, {
      address: 'https://example.org/geteilt/doc1111111',
    });
    expect(calls).toEqual([]);
    expect(result.text).toContain('keine Adresse einer Seite dieses eXocortex');
  });

  it('reads the path of the address it was handed when it was told no origin', async () => {
    const { client, calls } = clientAt(undefined, () => detail);
    await pageResolveLinkTool.run(client, {
      address: 'https://irgendwo.example/arbeitsbereich/ws11111111/seite/doc1111111',
    });
    expect(calls).toEqual(['/api/documents/doc1111111']);
  });

  it('answers a page the caller may not open like a missing one', async () => {
    const { client } = clientAt('https://exocortex.app', () => {
      throw new ExocortexApiError('not_found', 'Not found', 404, null);
    });
    const result = await pageResolveLinkTool.run(client, {
      address: '/geteilt/doc1111111',
    });
    expect(result.text).toContain('nennt keine Seite, die du lesen kannst');
  });

  it('still needs a workspace for a title or an identity', async () => {
    const { client } = clientAt('https://exocortex.app', () => detail);
    await expect(pageResolveLinkTool.run(client, { title: 'Ziel' })).rejects.toBeInstanceOf(
      ToolInputValidationError,
    );
  });
});

describe('pageRenameTool', () => {
  const page = {
    id: 'doc123456',
    workspaceId: 'ws1234567',
    parentId: null,
    type: 'PAGE' as const,
    title: 'Unbenannt',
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

  it('reports a rename to the same title as no change and names the archive (#217)', async () => {
    const { client } = createFakeClient({ ...page, unchanged: true });

    const result = await pageRenameTool.run(client, {
      documentId: 'doc123456',
      title: 'Unbenannt',
    });

    expect(result.text).toMatch(/^Nichts geändert/);
    expect(result.text).toContain('exo_page_archive');
    expect(result.text).not.toContain('Seite umbenannt');
  });

  it('reports a real rename as one', async () => {
    const { client, calls } = createFakeClient({ ...page, title: 'Kartons' });

    const result = await pageRenameTool.run(client, { documentId: 'doc123456', title: 'Kartons' });

    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/documents/doc123456' });
    expect(result.text).toMatch(/^Seite umbenannt: Kartons/);
  });
});
