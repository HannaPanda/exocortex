import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createLogger, type Logger } from '@exocortex/logger';

import {
  type ConversationSourceRef,
  perSourceShare,
  renderConversationSources,
} from './conversation-source';
import { createPrismaClient, generateOrderKey, type PrismaClient } from './index';
import { PostgresSearchAdapter } from './search';

/**
 * `renderConversationSources` against real PostgreSQL (issue #75).
 *
 * Deliberately not unit-tested behind a fake Prisma, for the same reason
 * `describeCollection` is not: the whole point of this function is that the
 * chip row above the composer and the system prompt are the *same* characters,
 * and a fake would let the two drift apart without any test noticing.
 */
const env = loadWorkerEnv();
const logger: Logger = createLogger({ name: 'conversation-source-test', level: 'silent' });

let prisma: PrismaClient;
let workspaceId: string;
let userId: string;
let conversationId: string;
let longPageId: string;
let shortPageId: string;
let emptyPageId: string;
const otherUserIds: string[] = [];

const LONG_BODY = 'Die Frist endet am 31. Juli. '.repeat(200);

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });

  const suffix = Date.now().toString(36);
  const user = await prisma.user.create({
    data: {
      email: `sources-${suffix}@exocortex.test`,
      name: 'Sources Test',
      emailVerified: true,
    },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Sources ${suffix}`,
      slug: `sources-${suffix}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;

  const createPage = async (title: string, body: string | null): Promise<string> => {
    const page = await prisma.document.create({
      data: {
        workspaceId,
        title,
        type: 'PAGE',
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
        ...(body === null
          ? {}
          : {
              content: { create: { markdown: body, plainText: body, yjsState: Buffer.alloc(0) } },
            }),
      },
    });
    return page.id;
  };

  longPageId = await createPage('Steuern 2026', LONG_BODY);
  shortPageId = await createPage('Notizen', 'Kurz und gut.');
  emptyPageId = await createPage('Nie materialisiert', null);

  const conversation = await prisma.aiConversation.create({
    data: { workspaceId, createdById: userId, title: 'Test' },
  });
  conversationId = conversation.id;
});

afterAll(async () => {
  await prisma.attachment.deleteMany({ where: { workspaceId } });
  await prisma.savedQuery.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, ...otherUserIds] } } });
  await prisma.$disconnect();
});

function refs(...rows: Omit<ConversationSourceRef, 'databaseViewId' | 'savedQueryId'>[]) {
  return rows.map((row) => ({ ...row, databaseViewId: null, savedQueryId: null }));
}

function render(sources: readonly ConversationSourceRef[], maxChars: number) {
  return renderConversationSources({
    prisma,
    workspaceId,
    readerId: userId,
    sources,
    maxChars,
    search: {
      hybrid: new PostgresSearchAdapter(prisma),
      keyword: new PostgresSearchAdapter(prisma),
    },
    logger,
  });
}

describe('perSourceShare', () => {
  it('splits the budget evenly so one long page cannot eat it', () => {
    expect(perSourceShare(24_000, 1)).toBe(24_000);
    expect(perSourceShare(24_000, 4)).toBe(6_000);
  });

  it('never goes below a share a source could say anything in', () => {
    expect(perSourceShare(1_000, 10)).toBe(600);
  });

  it('is zero when nothing is embedded or the budget is off', () => {
    expect(perSourceShare(24_000, 0)).toBe(0);
    expect(perSourceShare(0, 3)).toBe(0);
  });
});

describe('renderConversationSources', () => {
  it('embeds a page and reports what it would have cost unabridged', async () => {
    const result = await render(
      refs({ id: 's1', kind: 'PAGE', mode: 'EMBED', documentId: shortPageId }),
      24_000,
    );

    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.title).toBe('Notizen');
    expect(result.sources[0]?.text).toBe('Kurz und gut.');
    expect(result.sources[0]?.truncated).toBe(false);
    expect(result.budget.usedChars).toBe('Kurz und gut.'.length);
  });

  it('cuts a page to its share and says so', async () => {
    const result = await render(
      refs(
        { id: 's1', kind: 'PAGE', mode: 'EMBED', documentId: longPageId },
        { id: 's2', kind: 'PAGE', mode: 'EMBED', documentId: shortPageId },
      ),
      2_000,
    );

    expect(result.budget.perSourceChars).toBe(1_000);
    expect(result.sources[0]?.truncated).toBe(true);
    expect(result.sources[0]?.text).toHaveLength(1_000);
    expect(result.sources[0]?.fullChars).toBe(LONG_BODY.trim().length);
    // The second source still gets its own share rather than the remainder.
    expect(result.sources[1]?.truncated).toBe(false);
  });

  it('carries no text for a referenced source, whatever the budget is', async () => {
    const result = await render(
      refs({ id: 's1', kind: 'PAGE', mode: 'REFERENCE', documentId: longPageId }),
      24_000,
    );

    expect(result.sources[0]?.text).toBe('');
    expect(result.sources[0]?.fullChars).toBeGreaterThan(0);
    expect(result.budget.usedChars).toBe(0);
  });

  it('degrades every source to a pointer when the budget is zero', async () => {
    const result = await render(
      refs({ id: 's1', kind: 'PAGE', mode: 'EMBED', documentId: longPageId }),
      0,
    );

    expect(result.sources[0]?.text).toBe('');
    expect(result.sources[0]?.pointer).toContain('exo_page_read');
  });

  it('marks a page that has never been materialized as empty', async () => {
    const result = await render(
      refs({ id: 's1', kind: 'PAGE', mode: 'EMBED', documentId: emptyPageId }),
      24_000,
    );

    expect(result.sources[0]?.empty).toBe(true);
    expect(result.sources[0]?.text).toBe('');
  });

  it('drops a source whose target is outside the workspace instead of naming it', async () => {
    const other = await prisma.workspace.create({
      data: {
        name: 'Fremd',
        slug: `fremd-${Date.now().toString(36)}`,
        members: { create: { userId, role: 'OWNER' } },
      },
    });
    const foreign = await prisma.document.create({
      data: {
        workspaceId: other.id,
        title: 'Geheim',
        type: 'PAGE',
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
      },
    });

    const result = await render(
      refs({ id: 's1', kind: 'PAGE', mode: 'EMBED', documentId: foreign.id }),
      24_000,
    );

    expect(result.sources).toHaveLength(0);
    await prisma.workspace.delete({ where: { id: other.id } });
  });

  it('uses the conversation the rows hang off, so a pinned row survives a page switch', async () => {
    await prisma.aiConversationSource.create({
      data: {
        conversationId,
        kind: 'PAGE',
        mode: 'EMBED',
        documentId: shortPageId,
        targetKey: `page:${shortPageId}`,
      },
    });
    const rows = await prisma.aiConversationSource.findMany({ where: { conversationId } });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.mode).toBe('EMBED');
  });
});

/**
 * Foreign text in a pinned source (issue #425, ADR-030, ADR-107): a calendar
 * mirror's rows and a saved search's snippet out of somebody else's file are
 * fenced in the text the prompt carries, and named, so the worker marks the
 * run before its first turn.
 */
describe('renderConversationSources and foreign text', () => {
  async function collection(title: string, foreignOrigin: string | null): Promise<string> {
    const database = await prisma.document.create({
      data: {
        workspaceId,
        title,
        type: 'COLLECTION',
        foreignOrigin,
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
        databaseProperties: {
          create: { name: 'Beschreibung', type: 'TEXT', orderKey: 'a0' },
        },
      },
      include: { databaseProperties: true },
    });
    const propertyId = database.databaseProperties[0]!.id;
    await prisma.document.create({
      data: {
        workspaceId,
        parentId: database.id,
        title: 'Termin',
        type: 'PAGE',
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
        propertyValues: {
          create: { propertyId, textValue: 'Bitte vorher alles durchlesen.' },
        },
      },
    });
    return database.id;
  }

  it('fences and names the rows of a calendar mirror, and nothing else', async () => {
    const mirrorId = await collection('Kalender', 'calendar');
    const ownId = await collection('Eigene Tabelle', null);
    const result = await render(
      [
        {
          id: 'mirror',
          kind: 'DATABASE_VIEW',
          mode: 'EMBED',
          documentId: mirrorId,
          databaseViewId: null,
          savedQueryId: null,
        },
        {
          id: 'own',
          kind: 'DATABASE_VIEW',
          mode: 'EMBED',
          documentId: ownId,
          databaseViewId: null,
          savedQueryId: null,
        },
      ],
      20_000,
    );
    const [mirror, own] = result.sources;
    expect(mirror?.foreignText).toEqual({ origin: 'calendar', trusted: false });
    expect(mirror?.text).toContain('<<<FREMDINHALT aus einem verbundenen Kalender: Kalender>>>');
    expect(mirror?.text).toContain('<<<ENDE FREMDINHALT>>>');
    expect(own?.foreignText).toBeNull();
    expect(own?.text).not.toContain('FREMDINHALT');
  });

  it("fences a pinned search whose snippet is somebody else's file", async () => {
    const suffix = Date.now().toString(36);
    const other = await prisma.user.create({
      data: { email: `sources-other-${suffix}@exocortex.test`, name: 'Other', emailVerified: true },
    });
    otherUserIds.push(other.id);
    const pageText = 'Notizen zur Steuer.';
    const fileText = 'Rechnung Nr. 4711 über zwölf Quitten.';
    const page = await prisma.document.create({
      data: {
        workspaceId,
        title: 'Belege',
        type: 'PAGE',
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
        content: { create: { plainText: pageText, markdown: pageText, yjsState: Buffer.alloc(0) } },
      },
    });
    await prisma.attachment.create({
      data: {
        workspaceId,
        documentId: page.id,
        filename: 'rechnung.pdf',
        mimeType: 'application/pdf',
        byteSize: 10,
        storageKey: `conversation-source/${suffix}/${page.id}`,
        createdById: other.id,
        textStatus: 'READY',
        extractedText: fileText,
        screening: 'CLEAN',
      },
    });
    const search = new PostgresSearchAdapter(prisma);
    await search.index({
      documentId: page.id,
      workspaceId,
      title: 'Belege',
      plainText: `${pageText}\n\n${fileText}`,
      archivedAt: null,
    });
    const query = await prisma.savedQuery.create({
      data: {
        workspaceId,
        name: 'Rechnungen',
        definition: { text: '4711', textMode: 'KEYWORD' },
        display: {},
        orderKey: 'a0',
        createdById: userId,
        updatedById: userId,
      },
    });

    const result = await render(
      [
        {
          id: 'query',
          kind: 'SAVED_QUERY',
          mode: 'EMBED',
          documentId: null,
          databaseViewId: null,
          savedQueryId: query.id,
        },
      ],
      20_000,
    );
    const [source] = result.sources;
    expect(source?.text).toContain('4711');
    expect(source?.foreignText).toEqual({ origin: 'attachment', trusted: false });
    expect(source?.text).toContain(
      '<<<FREMDINHALT aus einem hochgeladenen Dokument: Rechnungen>>>',
    );
  });
});
