import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { loadDotEnv } from '@exocortex/config';
import { type ApiEnv } from '@exocortex/config';
import {
  CONFIGURED_PROPERTY_TYPES,
  DATABASE_TITLE_COLUMN_KEY,
  type DatabaseBoardColumns,
  type DatabasePropertyType,
  IMPLEMENTED_PROPERTY_TYPES,
} from '@exocortex/contracts';
import { createPrismaClient, PostgresSearchAdapter, type PrismaClient } from '@exocortex/database';
import { findUnreferencedPropertyFiles } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { QueueRegistry, testQueuePrefix } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AttachmentsService } from '../attachments/attachments.service';
import { CellFilesService } from '../attachments/cell-files.service';
import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import { DocumentMoveService } from '../documents/document-move.service';
import { DocumentTrashService } from '../documents/document-trash.service';
import { DocumentsService } from '../documents/documents.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { DatabasePropertiesService } from './database-properties.service';
import { DatabaseRowsService } from './database-rows.service';
import { DatabaseViewsService } from './database-views.service';

/**
 * Database schema (properties/views) and row/query-engine tests against the
 * real database, following the pattern `documents.integration.test.ts`
 * already establishes: services constructed directly, no HTTP layer.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });

/** Nothing here deletes a page, so the storage half of the service is never reached. */
const noopStorage = {} as unknown as ObjectStorage;

let prisma: PrismaClient;
let queues: QueueRegistry;
let documents: DocumentsService;
let properties: DatabasePropertiesService;
let views: DatabaseViewsService;
let rows: DatabaseRowsService;
let attachments: AttachmentsService;
let workspaceId: string;
let otherWorkspaceId: string;
let ownerId: string;
let guestId: string;

const emitted: { type: string; documentId?: string }[] = [];
const realtime = {
  emit: async (
    type: string,
    _workspaceId: string,
    _correlationId: string,
    payload: { documentId?: string },
  ) => {
    emitted.push({ type, documentId: payload.documentId });
  },
} as unknown as RealtimeService;

const correlationId = 'db-test-correlation';

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  queues = new QueueRegistry({
    redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
    logger,
    prefix: testQueuePrefix('api-databases'),
  });
  const access = new WorkspaceAccessService(prisma);
  const outbox = new OutboxService(prisma, logger);
  documents = new DocumentsService(
    prisma,
    queues,
    logger,
    noopStorage,
    access,
    outbox,
    realtime,
    new DocumentTrashService(prisma, queues, logger, noopStorage, access, outbox, realtime),
    new DocumentMoveService(prisma, queues, logger, access, outbox, realtime),
  );
  properties = new DatabasePropertiesService(prisma, access, outbox, realtime);
  views = new DatabaseViewsService(prisma, access, realtime);
  rows = new DatabaseRowsService(prisma, access, documents, outbox, realtime);
  attachments = new AttachmentsService(
    prisma,
    {
      putObject: async () => undefined,
      createDownloadUrl: async () => 'https://storage.test/object',
    } as unknown as ObjectStorage,
    { MAX_UPLOAD_BYTES: 1024 * 1024 } as ApiEnv,
    logger,
    // A plain-text file has no text engine, so the queue is never reached.
    {} as unknown as QueueRegistry,
    access,
    outbox,
    {
      // The upload limit is the one number asked for; every switch is off.
      getKey: async (key: string) =>
        key === 'attachments.maxUploadBytes' ? Number.MAX_SAFE_INTEGER : false,
      // No storage limit for the workspace (issue #272, step 1c).
      forWorkspace: async () => ({ settings: { 'attachments.workspaceStorageLimitBytes': 0 } }),
    } as unknown as ConstructorParameters<typeof AttachmentsService>[7],
    new CellFilesService(prisma, access, outbox, realtime),
  );

  const suffix = Date.now().toString(36);
  const [owner, guest] = await Promise.all([
    prisma.user.create({
      data: { email: `db-owner-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `db-guest-${suffix}@exocortex.test`, name: 'Guest', emailVerified: true },
    }),
  ]);
  ownerId = owner.id;
  guestId = guest.id;

  const workspace = await prisma.workspace.create({
    data: {
      name: `Databases ${suffix}`,
      slug: `databases-${suffix}`,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: guestId, role: 'GUEST' },
        ],
      },
    },
  });
  workspaceId = workspace.id;

  const other = await prisma.workspace.create({
    data: {
      name: `Other DB ${suffix}`,
      slug: `other-db-${suffix}`,
      members: { create: { userId: ownerId, role: 'OWNER' } },
    },
  });
  otherWorkspaceId = other.id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, guestId] } } });
  await queues.obliterateAll();
  await queues.close();
  await prisma.$disconnect();
});

async function createCollection(title: string, targetWorkspaceId = workspaceId): Promise<string> {
  const document = await documents.create({
    workspaceId: targetWorkspaceId,
    userId: ownerId,
    request: { title, type: 'COLLECTION', parentId: null },
    correlationId,
  });
  return document.id;
}

/** The types that mean something on their own; the other three need a config. */
const PLAIN_PROPERTY_TYPES = IMPLEMENTED_PROPERTY_TYPES.filter(
  (type) => !CONFIGURED_PROPERTY_TYPES.includes(type as (typeof CONFIGURED_PROPERTY_TYPES)[number]),
);

async function createProperty(
  collectionId: string,
  type: DatabasePropertyType,
  name: string,
  config?: Record<string, unknown>,
): Promise<string> {
  const property = await properties.create({
    collectionDocumentId: collectionId,
    userId: ownerId,
    request: { type, name, config },
    correlationId,
  });
  return property.id;
}

describe('database properties', () => {
  it('creates a property for every plain type', async () => {
    const collectionId = await createCollection('Aufgaben');
    for (const type of PLAIN_PROPERTY_TYPES) {
      const property = await properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type, name: `Feld ${type}` },
        correlationId,
      });
      expect(property.type).toBe(type);
      expect(property.documentId).toBe(collectionId);
    }
  });

  it('creates a choice column with its options in order (issue #340)', async () => {
    const collectionId = await createCollection('Mit Optionen');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        type: 'MULTI_SELECT',
        name: 'Schlagworte',
        options: [
          { label: 'Rot', color: 'red' },
          { label: 'Grün', color: 'green' },
          { label: 'Blau', color: 'blue' },
        ],
      },
      correlationId,
    });
    expect(property.options.map((option) => [option.label, option.color])).toEqual([
      ['Rot', 'red'],
      ['Grün', 'green'],
      ['Blau', 'blue'],
    ]);
    const [listed] = await properties.list(collectionId, ownerId);
    expect(listed?.options.map((option) => option.label)).toEqual(['Rot', 'Grün', 'Blau']);
  });

  it('refuses options on a column that is not a choice', async () => {
    const collectionId = await createCollection('Text mit Optionen');
    await expect(
      properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type: 'TEXT', name: 'Notiz', options: [{ label: 'A', color: 'gray' }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(await properties.list(collectionId, ownerId)).toHaveLength(0);
  });

  it('rejects a relation without a configuration', async () => {
    const collectionId = await createCollection('Ohne Konfiguration');
    await expect(
      properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type: 'RELATION', name: 'Verknüpfung' },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects adding a property to a plain page', async () => {
    const page = await documents.create({
      workspaceId,
      userId: ownerId,
      request: { title: 'Keine Datenbank', type: 'PAGE', parentId: null },
      correlationId,
    });
    await expect(
      properties.create({
        collectionDocumentId: page.id,
        userId: ownerId,
        request: { type: 'TEXT', name: 'Feld' },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('denies a guest managing the schema but allows reading it', async () => {
    const collectionId = await createCollection('Gastschutz');
    await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Titel' },
      correlationId,
    });

    await expect(
      properties.create({
        collectionDocumentId: collectionId,
        userId: guestId,
        request: { type: 'TEXT', name: 'Noch ein Feld' },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);

    const list = await properties.list(collectionId, guestId);
    expect(list).toHaveLength(1);
  });

  it('rejects a property reference from a different workspace document', async () => {
    const foreignCollectionId = await createCollection('Fremd', otherWorkspaceId);
    await expect(properties.list(foreignCollectionId, guestId)).rejects.toBeInstanceOf(
      AuthorizationError,
    );
  });

  it('orders new properties after existing ones and supports reorder', async () => {
    const collectionId = await createCollection('Reihenfolge');
    const first = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Erstes' },
      correlationId,
    });
    const second = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Zweites' },
      correlationId,
    });
    expect(first.orderKey < second.orderKey).toBe(true);

    const reordered = await properties.reorder({
      propertyId: second.id,
      userId: ownerId,
      request: { afterPropertyId: null },
      correlationId,
    });
    const list = await properties.list(collectionId, ownerId);
    expect(list[0]?.id).toBe(reordered.id);
  });

  it('manages SELECT options', async () => {
    const collectionId = await createCollection('Status');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'SELECT', name: 'Status' },
      correlationId,
    });
    const option = await properties.createOption({
      propertyId: property.id,
      userId: ownerId,
      request: { label: 'Erledigt', color: 'green' },
      correlationId,
    });
    expect(option.color).toBe('green');

    const renamed = await properties.updateOption({
      optionId: option.id,
      userId: ownerId,
      request: { label: 'Fertig' },
      correlationId,
    });
    expect(renamed.label).toBe('Fertig');

    await properties.deleteOption({ optionId: option.id, userId: ownerId, correlationId });
    const [reloaded] = await properties.list(collectionId, ownerId);
    expect(reloaded?.options).toEqual([]);
  });

  it('orders options and keeps board settings to options and columns that exist', async () => {
    const collectionId = await createCollection('Board');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        type: 'SELECT',
        name: 'Status',
        options: [
          { label: 'Offen', color: 'gray' },
          { label: 'Erledigt', color: 'green' },
          { label: 'In Arbeit', color: 'blue' },
        ],
      },
      correlationId,
    });
    const due = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'DATE', name: 'Fällig' },
      correlationId,
    });
    const files = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'FILES', name: 'Dateien' },
      correlationId,
    });
    const [open, done, doing] = property.options.map((option) => option.id) as [
      string,
      string,
      string,
    ];
    const place = async (optionId: string, afterOptionId: string | null): Promise<string[]> => {
      await properties.updateOption({
        optionId,
        userId: ownerId,
        request: { afterOptionId },
        correlationId,
      });
      const list = await properties.list(collectionId, ownerId);
      return list.find((entry) => entry.id === property.id)!.options.map((entry) => entry.label);
    };
    expect(await place(doing, open)).toEqual(['Offen', 'In Arbeit', 'Erledigt']);
    expect(await place(done, null)).toEqual(['Erledigt', 'Offen', 'In Arbeit']);
    expect(await place(done, doing)).toEqual(['Offen', 'In Arbeit', 'Erledigt']);
    // An option of another column is no neighbour.
    await expect(place(done, due.id)).rejects.toMatchObject({ code: 'not_found' });

    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'BOARD', name: 'Board' },
      correlationId,
    });
    const setColumns = (boardColumns: DatabaseBoardColumns) =>
      views.update({
        viewId: view.id,
        userId: ownerId,
        request: { config: { boardColumns } },
        correlationId,
      });
    await expect(setColumns({ Offen: { hidden: true } })).rejects.toMatchObject({
      details: { candidates: [{ label: 'Offen' }, { label: 'In Arbeit' }, { label: 'Erledigt' }] },
    });
    await expect(
      setColumns({ [open]: { sort: { propertyId: files.id, direction: 'asc' } } }),
    ).rejects.toMatchObject({ details: { candidates: [{ name: 'Status' }, { name: 'Fällig' }] } });

    const sort = { propertyId: due.id, direction: 'desc' as const };
    await setColumns({ [done]: { limit: 5, sort }, [doing]: { hidden: true }, __no_value__: {} });
    await properties.deleteOption({ optionId: doing, userId: ownerId, correlationId });
    await properties.delete({ propertyId: due.id, userId: ownerId, correlationId });
    const [stored] = await views.list(collectionId, ownerId);
    expect(stored?.config.boardColumns).toEqual({ [done]: { limit: 5 }, __no_value__: {} });
  });

  it('audits and cascades a property deletion', async () => {
    const collectionId = await createCollection('Löschbar');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Weg damit' },
      correlationId,
    });

    await properties.delete({ propertyId: property.id, userId: ownerId, correlationId });

    const audited = await prisma.auditLog.findFirst({
      where: { action: 'database.property.deleted', targetId: property.id },
    });
    expect(audited).not.toBeNull();
    expect(await prisma.databaseProperty.findUnique({ where: { id: property.id } })).toBeNull();
  });
});

describe('database views', () => {
  it('creates a view of every type with empty defaults', async () => {
    const collectionId = await createCollection('Ansichten');
    for (const type of ['TABLE', 'BOARD', 'GALLERY', 'CALENDAR'] as const) {
      const view = await views.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type, name: `Ansicht ${type}` },
        correlationId,
      });
      expect(view.type).toBe(type);
      expect(view.filters).toEqual({ combinator: 'and', conditions: [] });
      expect(view.sorts).toEqual([]);
    }
  });

  it('updates filters and sorts on a view', async () => {
    const collectionId = await createCollection('Filterbar');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'CHECKBOX', name: 'Erledigt' },
      correlationId,
    });
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'Offen' },
      correlationId,
    });

    const updated = await views.update({
      viewId: view.id,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: property.id, operator: 'equals', value: false }],
        },
        sorts: [{ propertyId: property.id, direction: 'asc' }],
      },
      correlationId,
    });

    expect(updated.filters.conditions).toHaveLength(1);
    expect(updated.sorts).toEqual([{ propertyId: property.id, direction: 'asc' }]);
  });

  it('reorders views', async () => {
    const collectionId = await createCollection('View-Reihenfolge');
    const a = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'A' },
      correlationId,
    });
    const b = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'B' },
      correlationId,
    });
    await views.reorder({
      viewId: b.id,
      userId: ownerId,
      request: { afterViewId: null },
      correlationId,
    });

    const list = await views.list(collectionId, ownerId);
    expect(list.map((entry) => entry.id)).toEqual([b.id, a.id]);
  });

  it('deletes a view', async () => {
    const collectionId = await createCollection('Löschbare Ansicht');
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'Weg' },
      correlationId,
    });
    await views.delete({ viewId: view.id, userId: ownerId, correlationId });
    expect(await views.list(collectionId, ownerId)).toEqual([]);
  });

  it('denies a guest managing views', async () => {
    const collectionId = await createCollection('Gast-Views');
    await expect(
      views.create({
        collectionDocumentId: collectionId,
        userId: guestId,
        request: { type: 'TABLE', name: 'Verboten' },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe('database rows', () => {
  async function setupTaskDatabase() {
    const collectionId = await createCollection('Aufgabenliste');
    const status = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'SELECT', name: 'Status' },
      correlationId,
    });
    const done = await properties.createOption({
      propertyId: status.id,
      userId: ownerId,
      request: { label: 'Erledigt', color: 'green' },
      correlationId,
    });
    const priority = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'NUMBER', name: 'Priorität' },
      correlationId,
    });
    const urgent = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'CHECKBOX', name: 'Dringend' },
      correlationId,
    });
    return { collectionId, status, done, priority, urgent };
  }

  it('creates a row as a real, editable child document with its own content', async () => {
    const { collectionId, status, done } = await setupTaskDatabase();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Rechnung schreiben', values: [{ propertyId: status.id, value: done.id }] },
      correlationId,
    });

    expect(row.document.parentId).toBe(collectionId);
    const detail = await documents.getDetail(row.document.id, ownerId);
    expect(detail.title).toBe('Rechnung schreiben');
    const content = await prisma.documentContent.findUnique({
      where: { documentId: row.document.id },
    });
    expect(content?.yjsState.byteLength).toBeGreaterThan(0);

    const statusValue = row.values.find((value) => value.propertyId === status.id);
    expect(statusValue?.value).toBe(done.id);
  });

  it('exposes computed properties without a stored value', async () => {
    const collectionId = await createCollection('Berechnete Felder');
    const createdBy = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'CREATED_BY', name: 'Erstellt von' },
      correlationId,
    });
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile', values: [] },
      correlationId,
    });

    const value = row.values.find((entry) => entry.propertyId === createdBy.id);
    expect(value?.value).toBe(ownerId);
    expect(await prisma.documentPropertyValue.count({ where: { propertyId: createdBy.id } })).toBe(
      0,
    );
  });

  it('rejects writing a computed property directly', async () => {
    const collectionId = await createCollection('Schreibschutz');
    const createdAt = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'CREATED_TIME', name: 'Erstellt am' },
      correlationId,
    });
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile', values: [] },
      correlationId,
    });

    await expect(
      rows.updateValues({
        rowId: row.document.id,
        userId: ownerId,
        request: { values: [{ propertyId: createdAt.id, value: '2026-01-01T00:00:00.000Z' }] },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('updates and clears row values', async () => {
    const { collectionId, priority } = await setupTaskDatabase();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile', values: [{ propertyId: priority.id, value: 3 }] },
      correlationId,
    });

    const updated = await rows.updateValues({
      rowId: row.document.id,
      userId: ownerId,
      request: { values: [{ propertyId: priority.id, value: null }] },
      correlationId,
    });
    expect(updated.values.find((entry) => entry.propertyId === priority.id)?.value).toBeNull();
  });

  describe('getForDocument (issue #17 context panel)', () => {
    it('answers a row document id with its values, keyed by property id', async () => {
      const { collectionId, status, done } = await setupTaskDatabase();
      const row = await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          title: 'Über den Umweg der Zeilen-ID gelesen',
          values: [{ propertyId: status.id, value: done.id }],
        },
        correlationId,
      });

      const answer = await rows.getForDocument(row.document.id, ownerId);
      expect(answer).not.toBeNull();
      expect(answer?.document.id).toBe(row.document.id);
      expect(answer?.values.find((entry) => entry.propertyId === status.id)?.value).toBe(done.id);
    });

    it('carries the columns of the row with it, in the database order (issue #254)', async () => {
      const { collectionId, status, priority, urgent } = await setupTaskDatabase();
      const row = await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: 'Kopf einer Zeile', values: [] },
        correlationId,
      });

      const answer = await rows.describeDocumentRow(row.document.id, ownerId);
      expect(answer.row?.document.id).toBe(row.document.id);
      const ids = answer.properties.map((property) => property.id);
      expect(ids).toEqual([status.id, priority.id, urgent.id]);
      expect(answer.properties.find((property) => property.id === status.id)?.options).not.toEqual(
        [],
      );

      const plain = await documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Keine Zeile', type: 'PAGE', parentId: null },
        correlationId,
      });
      expect(await rows.describeDocumentRow(plain.id, ownerId)).toEqual({
        row: null,
        properties: [],
        foreignText: null,
      });
    });

    it('answers null for an ordinary page, not an error', async () => {
      const documentId = await documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Gewöhnliche Seite', type: 'PAGE', parentId: null },
        correlationId,
      });

      expect(await rows.getForDocument(documentId.id, ownerId)).toBeNull();
    });

    it('answers null for a database itself, and for a page whose parent is not a database', async () => {
      const collectionId = await createCollection('Datenbank selbst');
      expect(await rows.getForDocument(collectionId, ownerId)).toBeNull();

      const plainParent = await documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Gewöhnlicher Elternteil', type: 'PAGE', parentId: null },
        correlationId,
      });
      const child = await documents.create({
        workspaceId,
        userId: ownerId,
        request: { title: 'Kind einer gewöhnlichen Seite', type: 'PAGE', parentId: plainParent.id },
        correlationId,
      });
      expect(await rows.getForDocument(child.id, ownerId)).toBeNull();
    });

    it('hands the columns to somebody only the row was shared with (issue #254)', async () => {
      const { collectionId, status } = await setupTaskDatabase();
      const row = await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: 'Nur diese Zeile geteilt', values: [] },
        correlationId,
      });
      const outsider = await prisma.user.create({
        data: {
          email: `db-outsider-${Date.now().toString(36)}@exocortex.test`,
          name: 'Outsider',
          emailVerified: true,
        },
      });
      try {
        await prisma.documentShare.create({
          data: {
            workspaceId,
            documentId: row.document.id,
            kind: 'USER',
            permission: 'READ',
            scope: 'PAGE_ONLY',
            granteeId: outsider.id,
            createdById: ownerId,
          },
        });

        const answer = await rows.describeDocumentRow(row.document.id, outsider.id);
        expect(answer.row?.document.id).toBe(row.document.id);
        expect(answer.properties.map((property) => property.id)).toContain(status.id);
        // The database itself stays behind its own check.
        await expect(properties.list(collectionId, outsider.id)).rejects.toBeInstanceOf(
          AuthorizationError,
        );
      } finally {
        await prisma.user.delete({ where: { id: outsider.id } });
      }
    });

    it('denies a non-member, the same as any other document read', async () => {
      const collectionId = await createCollection('Fremde Datenbank', otherWorkspaceId);
      const row = await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: 'Fremde Zeile', values: [] },
        correlationId,
      });

      await expect(rows.getForDocument(row.document.id, guestId)).rejects.toBeInstanceOf(
        AuthorizationError,
      );
    });
  });

  it('filters rows by a SELECT value and a NUMBER comparison', async () => {
    const { collectionId, status, done, priority } = await setupTaskDatabase();
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        title: 'Wichtig und erledigt',
        values: [
          { propertyId: status.id, value: done.id },
          { propertyId: priority.id, value: 5 },
        ],
      },
      correlationId,
    });
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Offen', values: [{ propertyId: priority.id, value: 1 }] },
      correlationId,
    });

    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [
            { propertyId: status.id, operator: 'equals', value: done.id },
            { propertyId: priority.id, operator: 'greater_than', value: 3 },
          ],
        },
        limit: 20,
      },
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.document.title).toBe('Wichtig und erledigt');
  });

  it('orders the rows by moving one beside another (issue #433)', async () => {
    const { collectionId } = await setupTaskDatabase();
    const ids: Record<string, string> = {};
    for (const title of ['Eins', 'Zwei', 'Drei']) {
      const row = await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title, values: [] },
        correlationId,
      });
      ids[title] = row.document.id;
    }
    const move = (
      title: string,
      beside: { afterSiblingId?: string; beforeSiblingId?: string },
    ): Promise<unknown> =>
      documents.move({
        documentId: ids[title] ?? '',
        userId: ownerId,
        request: { parentId: collectionId, ...beside },
        correlationId,
      });
    const titles = async (): Promise<string[]> => {
      const result = await rows.query({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { limit: 50 },
      });
      return result.rows.map((row) => row.document.title);
    };

    await move('Drei', { afterSiblingId: ids.Eins });
    expect(await titles()).toEqual(['Eins', 'Drei', 'Zwei']);
    await move('Zwei', { beforeSiblingId: ids.Eins });
    expect(await titles()).toEqual(['Zwei', 'Eins', 'Drei']);
  });

  it('sorts rows by a NUMBER property', async () => {
    const { collectionId, priority } = await setupTaskDatabase();
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Niedrig', values: [{ propertyId: priority.id, value: 1 }] },
      correlationId,
    });
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Hoch', values: [{ propertyId: priority.id, value: 9 }] },
      correlationId,
    });

    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { sorts: [{ propertyId: priority.id, direction: 'desc' }], limit: 20 },
    });

    expect(result.rows.map((row) => row.document.title)).toEqual(['Hoch', 'Niedrig']);
  });

  it('sorts by a date first and the row name second (issue #296)', async () => {
    const collectionId = await createCollection('Belege');
    const date = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'DATE', name: 'Datum' },
      correlationId,
    });
    for (const [title, day] of [
      ['Beta', '2026-03-01'],
      ['Alpha', '2026-03-01'],
      ['Gamma', '2026-05-01'],
    ] as const) {
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title, values: [{ propertyId: date.id, value: day }] },
        correlationId,
      });
    }

    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        sorts: [
          { propertyId: date.id, direction: 'desc' },
          { propertyId: DATABASE_TITLE_COLUMN_KEY, direction: 'asc' },
        ],
        limit: 20,
      },
    });
    expect(result.rows.map((row) => row.document.title)).toEqual(['Gamma', 'Alpha', 'Beta']);
  });

  it('keeps a saved view working after a column it sorts and filters by is deleted', async () => {
    const { collectionId, priority, urgent } = await setupTaskDatabase();
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Bleibt', values: [{ propertyId: urgent.id, value: true }] },
      correlationId,
    });
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'Nach Priorität' },
      correlationId,
    });
    await views.update({
      viewId: view.id,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [
            { propertyId: urgent.id, operator: 'equals', value: true },
            {
              combinator: 'or',
              conditions: [
                { propertyId: priority.id, operator: 'greater_than', value: 0 },
                { propertyId: priority.id, operator: 'is_empty' },
              ],
            },
          ],
        },
        sorts: [
          { propertyId: priority.id, direction: 'desc' },
          { propertyId: DATABASE_TITLE_COLUMN_KEY, direction: 'asc' },
        ],
      },
      correlationId,
    });

    await properties.delete({ propertyId: priority.id, userId: ownerId, correlationId });

    const stored = (await views.list(collectionId, ownerId)).find((entry) => entry.id === view.id);
    expect(stored?.sorts).toEqual([{ propertyId: DATABASE_TITLE_COLUMN_KEY, direction: 'asc' }]);
    expect(stored?.filters).toEqual({
      combinator: 'and',
      conditions: [{ propertyId: urgent.id, operator: 'equals', value: true }],
    });
    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { viewId: view.id, limit: 20 },
    });
    expect(result.rows.map((row) => row.document.title)).toEqual(['Bleibt']);
  });

  it('colours a calendar by a choice column and forgets the column when it is deleted', async () => {
    const { collectionId, status, priority } = await setupTaskDatabase();
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'CALENDAR', name: 'Kalender' },
      correlationId,
    });

    // Only a choice column of this database carries option colours.
    await expect(
      views.update({
        viewId: view.id,
        userId: ownerId,
        request: { config: { colorPropertyId: priority.id } },
        correlationId,
      }),
    ).rejects.toMatchObject({ details: { candidates: [{ id: status.id, name: 'Status' }] } });

    const coloured = await views.update({
      viewId: view.id,
      userId: ownerId,
      request: { config: { colorPropertyId: status.id, calendarMode: 'WEEK' } },
      correlationId,
    });
    expect(coloured.config.colorPropertyId).toBe(status.id);

    await properties.delete({ propertyId: status.id, userId: ownerId, correlationId });

    const stored = (await views.list(collectionId, ownerId)).find((entry) => entry.id === view.id);
    expect(stored?.config.colorPropertyId).toBeNull();
    expect(stored?.config.calendarMode).toBe('WEEK');
  });

  it('queries through a saved view', async () => {
    const { collectionId, urgent } = await setupTaskDatabase();
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Dringend', values: [{ propertyId: urgent.id, value: true }] },
      correlationId,
    });
    await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Kann warten', values: [{ propertyId: urgent.id, value: false }] },
      correlationId,
    });
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'Nur dringend' },
      correlationId,
    });
    await views.update({
      viewId: view.id,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: urgent.id, operator: 'equals', value: true }],
        },
      },
      correlationId,
    });

    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { viewId: view.id, limit: 20 },
    });
    expect(result.rows.map((row) => row.document.title)).toEqual(['Dringend']);
  });

  it('narrows a saved view with inline filters instead of replacing them', async () => {
    const { collectionId, urgent, priority } = await setupTaskDatabase();
    for (const [title, isUrgent, level] of [
      ['Dringend und laut', true, 9],
      ['Dringend und leise', true, 1],
      ['Kann warten', false, 9],
    ] as const) {
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          title,
          values: [
            { propertyId: urgent.id, value: isUrgent },
            { propertyId: priority.id, value: level },
          ],
        },
        correlationId,
      });
    }
    const view = await views.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TABLE', name: 'Nur dringend' },
      correlationId,
    });
    await views.update({
      viewId: view.id,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: urgent.id, operator: 'equals', value: true }],
        },
      },
      correlationId,
    });

    const result = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        viewId: view.id,
        limit: 20,
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: priority.id, operator: 'greater_than', value: 5 }],
        },
      },
    });

    // Not ['Dringend und laut', 'Kann warten']: the inline condition is added
    // to the view's own, so the row the view hides stays hidden.
    expect(result.rows.map((row) => row.document.title)).toEqual(['Dringend und laut']);
  });

  it('paginates with a cursor', async () => {
    const collectionId = await createCollection('Viele Zeilen');
    for (let index = 0; index < 5; index += 1) {
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: `Zeile ${index}`, values: [] },
        correlationId,
      });
    }

    const firstPage = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { limit: 2 },
    });
    expect(firstPage.rows).toHaveLength(2);
    expect(firstPage.nextCursor).not.toBeNull();

    const secondPage = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { limit: 2, cursor: firstPage.nextCursor ?? undefined },
    });
    expect(secondPage.rows).toHaveLength(2);
    expect(secondPage.rows[0]?.document.id).not.toBe(firstPage.rows[0]?.document.id);
  });

  it('shows every row once across the pages when rows share a place (issue #447)', async () => {
    const collectionId = await createCollection('Gleicher Platz');
    for (let index = 0; index < 7; index += 1) {
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: `Zeile ${index}`, values: [] },
        correlationId,
      });
    }
    await prisma.document.updateMany({
      where: { parentId: collectionId },
      data: { orderKey: 'V' },
    });

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await rows.query({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { limit: 2, cursor },
      });
      seen.push(...page.rows.map((row) => row.document.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual([...seen].sort((a, b) => (a < b ? -1 : 1)));
    expect(new Set(seen).size).toBe(7);
  });

  it('rejects a filter that references a property from a different collection', async () => {
    const { collectionId } = await setupTaskDatabase();
    const otherCollectionId = await createCollection('Andere Datenbank');
    const otherProperty = await properties.create({
      collectionDocumentId: otherCollectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Fremdes Feld' },
      correlationId,
    });

    await expect(
      rows.query({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          filters: {
            combinator: 'and',
            conditions: [{ propertyId: otherProperty.id, operator: 'is_empty' }],
          },
          limit: 20,
        },
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('never returns rows from another workspace', async () => {
    const foreignCollectionId = await createCollection('Fremdes Board', otherWorkspaceId);
    await rows.create({
      collectionDocumentId: foreignCollectionId,
      userId: ownerId,
      request: { title: 'Fremde Zeile', values: [] },
      correlationId,
    });

    await expect(
      rows.query({
        collectionDocumentId: foreignCollectionId,
        userId: guestId,
        request: { limit: 20 },
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe('date spans', () => {
  /** A calendar-shaped database: one DATE property configured as a span with times. */
  async function setupCalendar() {
    const collectionId = await createCollection('Termine');
    const when = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'DATE', name: 'Zeitraum' },
      correlationId,
    });
    await properties.update({
      propertyId: when.id,
      userId: ownerId,
      request: { config: { includeTime: true, isRange: true, timeZone: 'Europe/Berlin' } },
      correlationId,
    });
    return { collectionId, whenId: when.id };
  }

  async function addEvent(
    collectionId: string,
    whenId: string,
    title: string,
    start: string,
    end: string | null,
  ) {
    return rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title, values: [{ propertyId: whenId, value: { start, end, allDay: false } }] },
      correlationId,
    });
  }

  it('round-trips a span and keeps the response in span shape', async () => {
    const { collectionId, whenId } = await setupCalendar();
    const row = await addEvent(
      collectionId,
      whenId,
      'Zahnarzt',
      '2026-08-20T08:00:00.000Z',
      '2026-08-20T09:00:00.000Z',
    );

    expect(row.values.find((value) => value.propertyId === whenId)?.value).toEqual({
      start: '2026-08-20T08:00:00.000Z',
      end: '2026-08-20T09:00:00.000Z',
      allDay: false,
    });
  });

  it('reads a time written without a zone in the zone of the column (#255)', async () => {
    const { collectionId, whenId } = await setupCalendar();
    // Noon in Berlin in winter is 11:00 UTC; a value with its own offset
    // keeps it.
    const row = await addEvent(
      collectionId,
      whenId,
      'Ohne Zone',
      '2026-11-26T12:00:00',
      '2026-11-26T14:00:00+01:00',
    );
    expect(row.values.find((value) => value.propertyId === whenId)?.value).toEqual({
      start: '2026-11-26T11:00:00.000Z',
      end: '2026-11-26T13:00:00.000Z',
      allDay: false,
    });
  });

  it('keeps a plain DATE property answering as an ISO string', async () => {
    const collectionId = await createCollection('Fristen');
    const due = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'DATE', name: 'Fällig am' },
      correlationId,
    });
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        title: 'Steuer',
        values: [{ propertyId: due.id, value: '2026-08-31T00:00:00.000Z' }],
      },
      correlationId,
    });

    // The shape every existing reader (Hermes, the morning briefing) relies on.
    expect(row.values.find((value) => value.propertyId === due.id)?.value).toBe(
      '2026-08-31T00:00:00.000Z',
    );
  });

  it('accepts a bare ISO string on a span property as a start without an end', async () => {
    const { collectionId, whenId } = await setupCalendar();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        title: 'Offen',
        values: [{ propertyId: whenId, value: '2026-08-21T10:00:00.000Z' }],
      },
      correlationId,
    });

    expect(row.values.find((value) => value.propertyId === whenId)?.value).toEqual({
      start: '2026-08-21T10:00:00.000Z',
      end: null,
      allDay: false,
    });
  });

  it('rejects a span on a property that is not one', async () => {
    const collectionId = await createCollection('Fristen ohne Zeitraum');
    const due = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'DATE', name: 'Fällig am' },
      correlationId,
    });

    await expect(
      rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          title: 'Falsch',
          values: [
            {
              propertyId: due.id,
              value: { start: '2026-08-01T00:00:00.000Z', end: null, allDay: false },
            },
          ],
        },
        correlationId,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('rejects a span that ends before it starts', async () => {
    const { collectionId, whenId } = await setupCalendar();
    await expect(
      addEvent(
        collectionId,
        whenId,
        'Rückwärts',
        '2026-08-20T10:00:00.000Z',
        '2026-08-20T09:00:00.000Z',
      ),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('refuses to turn the span off while rows still carry an end', async () => {
    const { collectionId, whenId } = await setupCalendar();
    await addEvent(
      collectionId,
      whenId,
      'Meeting',
      '2026-08-20T08:00:00.000Z',
      '2026-08-20T09:00:00.000Z',
    );

    await expect(
      properties.update({
        propertyId: whenId,
        userId: ownerId,
        request: { config: { includeTime: true, isRange: false, timeZone: null } },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_property_date_range_in_use' });
  });

  describe('the overlaps operator', () => {
    /**
     * Three events around one window, so the half-open boundaries are actually
     * exercised rather than assumed: the window is 20.08. 09:00 to 10:00.
     */
    async function setupWindow() {
      const { collectionId, whenId } = await setupCalendar();
      const before = await addEvent(
        collectionId,
        whenId,
        'Endet genau am Fensteranfang',
        '2026-08-20T08:00:00.000Z',
        '2026-08-20T09:00:00.000Z',
      );
      const inside = await addEvent(
        collectionId,
        whenId,
        'Mitten im Fenster',
        '2026-08-20T09:15:00.000Z',
        '2026-08-20T09:45:00.000Z',
      );
      const after = await addEvent(
        collectionId,
        whenId,
        'Beginnt genau am Fensterende',
        '2026-08-20T10:00:00.000Z',
        '2026-08-20T11:00:00.000Z',
      );
      const across = await addEvent(
        collectionId,
        whenId,
        'Mehrtägig',
        '2026-08-19T00:00:00.000Z',
        '2026-08-22T00:00:00.000Z',
      );
      return { collectionId, whenId, before, inside, after, across };
    }

    async function titlesInWindow(collectionId: string, whenId: string, from: string, to: string) {
      const result = await rows.query({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          limit: 50,
          filters: {
            combinator: 'and',
            conditions: [{ propertyId: whenId, operator: 'overlaps', value: [from, to] }],
          },
        },
      });
      return result.rows.map((row) => row.document.title).sort();
    }

    it('excludes a span that only touches the window boundary', async () => {
      const { collectionId, whenId } = await setupWindow();
      const titles = await titlesInWindow(
        collectionId,
        whenId,
        '2026-08-20T09:00:00.000Z',
        '2026-08-20T10:00:00.000Z',
      );

      // The span ending at 09:00 and the one starting at 10:00 are outside a
      // half-open window; the multi-day span covers it.
      expect(titles).toEqual(['Mehrtägig', 'Mitten im Fenster']);
    });

    it('matches a point in time inside the window and not one outside it', async () => {
      const { collectionId, whenId } = await setupCalendar();
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          title: 'Punkt drin',
          values: [{ propertyId: whenId, value: '2026-09-01T12:00:00.000Z' }],
        },
        correlationId,
      });
      await rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: {
          title: 'Punkt draußen',
          values: [{ propertyId: whenId, value: '2026-09-02T12:00:00.000Z' }],
        },
        correlationId,
      });

      const titles = await titlesInWindow(
        collectionId,
        whenId,
        '2026-09-01T00:00:00.000Z',
        '2026-09-02T00:00:00.000Z',
      );
      expect(titles).toEqual(['Punkt drin']);
    });

    it('rejects the operator on a property type that has no span', async () => {
      const { collectionId } = await setupCalendar();
      const note = await properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type: 'TEXT', name: 'Notiz' },
        correlationId,
      });

      await expect(
        rows.query({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: {
            limit: 20,
            filters: {
              combinator: 'and',
              conditions: [
                { propertyId: note.id, operator: 'overlaps', value: ['2026-08-01', '2026-08-02'] },
              ],
            },
          },
        }),
      ).rejects.toBeInstanceOf(AppError);
    });
  });
});

/**
 * RELATION, ROLLUP and FORMULA end to end (issue #76).
 *
 * Against the real database on purpose: the whole point of the three types is
 * that they are computed by the query engine, so a test with a stubbed Prisma
 * would prove that the TypeScript around the SQL is well typed and nothing
 * about whether the SQL is right.
 */
describe('linked and computed properties', () => {
  interface Fixture {
    projects: string;
    tasks: string;
    cost: string;
    due: string;
    done: string;
    link: string;
  }

  async function createLinkedDatabases(label: string): Promise<Fixture> {
    const tasks = await createCollection(`Aufgaben ${label}`);
    const projects = await createCollection(`Projekte ${label}`);
    const cost = await createProperty(tasks, 'NUMBER', 'Kosten');
    const due = await createProperty(tasks, 'DATE', 'Fällig');
    const done = await createProperty(tasks, 'CHECKBOX', 'Erledigt');
    const link = await createProperty(projects, 'RELATION', 'Aufgaben', {
      targetCollectionId: tasks,
      allowMultiple: true,
    });
    return { projects, tasks, cost, due, done, link };
  }

  async function addTask(
    fixture: Fixture,
    title: string,
    values: { propertyId: string; value: unknown }[],
  ): Promise<string> {
    const row = await rows.create({
      collectionDocumentId: fixture.tasks,
      userId: ownerId,
      request: { title, values: values as never },
      correlationId,
    });
    return row.document.id;
  }

  function valueOf(row: { values: { propertyId: string; value: unknown }[] }, propertyId: string) {
    return row.values.find((entry) => entry.propertyId === propertyId)?.value ?? null;
  }

  it('stores a relation as row ids and reads them back', async () => {
    const fixture = await createLinkedDatabases('A');
    const first = await addTask(fixture, 'Erste', []);
    const second = await addTask(fixture, 'Zweite', []);

    const project = await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Projekt', values: [{ propertyId: fixture.link, value: [first, second] }] },
      correlationId,
    });
    expect(valueOf(project, fixture.link)).toEqual([first, second]);
  });

  it('refuses an id that is not a row of the linked database', async () => {
    const fixture = await createLinkedDatabases('B');
    const project = await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Projekt', values: [] },
      correlationId,
    });
    await expect(
      rows.updateValues({
        rowId: project.document.id,
        userId: ownerId,
        request: { values: [{ propertyId: fixture.link, value: [fixture.tasks] }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses a relation pointing at another workspace', async () => {
    const here = await createCollection('Hier');
    const elsewhere = await createCollection('Woanders', otherWorkspaceId);
    await expect(
      properties.create({
        collectionDocumentId: here,
        userId: ownerId,
        request: {
          type: 'RELATION',
          name: 'Fremd',
          config: { targetCollectionId: elsewhere, allowMultiple: true },
        },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('counts, sums and dates over the linked rows', async () => {
    const fixture = await createLinkedDatabases('C');
    const cheap = await addTask(fixture, 'Billig', [
      { propertyId: fixture.cost, value: 10 },
      { propertyId: fixture.due, value: '2026-03-01T00:00:00.000Z' },
    ]);
    const dear = await addTask(fixture, 'Teuer', [
      { propertyId: fixture.cost, value: 32.5 },
      { propertyId: fixture.due, value: '2026-05-01T00:00:00.000Z' },
    ]);

    const count = await createProperty(fixture.projects, 'ROLLUP', 'Anzahl', {
      relationPropertyId: fixture.link,
      targetPropertyId: null,
      aggregate: 'count',
    });
    const sum = await createProperty(fixture.projects, 'ROLLUP', 'Gesamtkosten', {
      relationPropertyId: fixture.link,
      targetPropertyId: fixture.cost,
      aggregate: 'sum',
    });
    const earliest = await createProperty(fixture.projects, 'ROLLUP', 'Erster Termin', {
      relationPropertyId: fixture.link,
      targetPropertyId: fixture.due,
      aggregate: 'earliest',
    });

    await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Projekt', values: [{ propertyId: fixture.link, value: [cheap, dear] }] },
      correlationId,
    });
    const empty = await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Leeres Projekt', values: [] },
      correlationId,
    });

    const page = await rows.query({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { limit: 20 },
    });
    const filled = page.rows.find((row) => row.document.title === 'Projekt');
    expect(valueOf(filled!, count)).toBe(2);
    expect(valueOf(filled!, sum)).toBe(42.5);
    // "Fällig" holds whole days, so the earliest of them is a day too: the
    // midnight instant would read as the evening before west of UTC (#255).
    expect(valueOf(filled!, earliest)).toBe('2026-03-01');

    // A project with no links counts zero and sums zero, but has no earliest
    // date: "no rows had a date" is empty, not a date.
    const none = page.rows.find((row) => row.document.id === empty.document.id);
    expect(valueOf(none!, count)).toBe(0);
    expect(valueOf(none!, sum)).toBe(0);
    expect(valueOf(none!, earliest)).toBeNull();
  });

  it('computes a formula over the row, and over a rollup of it', async () => {
    const fixture = await createLinkedDatabases('D');
    const task = await addTask(fixture, 'Eine', [{ propertyId: fixture.cost, value: 20 }]);
    const budget = await createProperty(fixture.projects, 'NUMBER', 'Budget');
    const spent = await createProperty(fixture.projects, 'ROLLUP', 'Ausgegeben', {
      relationPropertyId: fixture.link,
      targetPropertyId: fixture.cost,
      aggregate: 'sum',
    });
    const left = await createProperty(fixture.projects, 'FORMULA', 'Rest', {
      expression: 'prop("Budget") - prop("Ausgegeben")',
    });
    const state = await createProperty(fixture.projects, 'FORMULA', 'Status', {
      expression: 'if(prop("Rest") < 0; "überzogen"; "im Rahmen")',
    });

    await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: {
        title: 'Projekt',
        values: [
          { propertyId: fixture.link, value: [task] },
          { propertyId: budget, value: 15 },
        ],
      },
      correlationId,
    });

    const page = await rows.query({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { limit: 20 },
    });
    const row = page.rows[0];
    expect(valueOf(row!, spent)).toBe(20);
    expect(valueOf(row!, left)).toBe(-5);
    expect(valueOf(row!, state)).toBe('überzogen');
  });

  it('filters and sorts by a rollup', async () => {
    const fixture = await createLinkedDatabases('E');
    const one = await addTask(fixture, 'Eins', []);
    const two = await addTask(fixture, 'Zwei', []);
    const count = await createProperty(fixture.projects, 'ROLLUP', 'Anzahl', {
      relationPropertyId: fixture.link,
      targetPropertyId: null,
      aggregate: 'count',
    });

    await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: {
        title: 'Zwei Aufgaben',
        values: [{ propertyId: fixture.link, value: [one, two] }],
      },
      correlationId,
    });
    await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Eine Aufgabe', values: [{ propertyId: fixture.link, value: [one] }] },
      correlationId,
    });

    const filtered = await rows.query({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: {
        limit: 20,
        filters: {
          combinator: 'and',
          conditions: [{ propertyId: count, operator: 'greater_than', value: 1 }],
        },
      },
    });
    expect(filtered.rows.map((row) => row.document.title)).toEqual(['Zwei Aufgaben']);

    const sorted = await rows.query({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { limit: 20, sorts: [{ propertyId: count, direction: 'desc' }] },
    });
    expect(sorted.rows.map((row) => row.document.title)).toEqual(['Zwei Aufgaben', 'Eine Aufgabe']);
  });

  it('refuses to write a computed column', async () => {
    const fixture = await createLinkedDatabases('F');
    const count = await createProperty(fixture.projects, 'ROLLUP', 'Anzahl', {
      relationPropertyId: fixture.link,
      targetPropertyId: null,
      aggregate: 'count',
    });
    const project = await rows.create({
      collectionDocumentId: fixture.projects,
      userId: ownerId,
      request: { title: 'Projekt', values: [] },
      correlationId,
    });
    await expect(
      rows.updateValues({
        rowId: project.document.id,
        userId: ownerId,
        request: { values: [{ propertyId: count, value: 7 }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses a formula that names a column which does not exist', async () => {
    const collectionId = await createCollection('Formelfehler');
    await expect(
      properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type: 'FORMULA', name: 'Kaputt', config: { expression: 'prop("Nichts") + 1' } },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_property_config_invalid' });
  });

  it('refuses two formulas that depend on each other', async () => {
    const collectionId = await createCollection('Kreis');
    await createProperty(collectionId, 'NUMBER', 'Basis');
    await createProperty(collectionId, 'FORMULA', 'A', { expression: 'prop("Basis") + 1' });
    await expect(
      properties.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { type: 'FORMULA', name: 'B', config: { expression: 'prop("A") + prop("B")' } },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_property_config_invalid' });
  });

  it('follows a column rename into the formulas that name it', async () => {
    const collectionId = await createCollection('Umbenennen');
    const basis = await createProperty(collectionId, 'NUMBER', 'Basis');
    const doubled = await createProperty(collectionId, 'FORMULA', 'Doppelt', {
      expression: 'prop("Basis") * 2',
    });

    await properties.update({
      propertyId: basis,
      userId: ownerId,
      request: { name: 'Grundwert' },
      correlationId,
    });

    const after = await properties.list(collectionId, ownerId);
    const formula = after.find((property) => property.id === doubled);
    expect(formula?.config).toMatchObject({ expression: 'prop("Grundwert") * 2' });

    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile', values: [{ propertyId: basis, value: 21 }] },
      correlationId,
    });
    const page = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { limit: 5 },
    });
    expect(
      valueOf(
        page.rows.find((entry) => entry.document.id === row.document.id)!,
        doubled,
      ),
    ).toBe(42);
  });

  it('refuses to delete a column a formula still reads', async () => {
    const collectionId = await createCollection('Noch benutzt');
    const basis = await createProperty(collectionId, 'NUMBER', 'Basis');
    await createProperty(collectionId, 'FORMULA', 'Doppelt', {
      expression: 'prop("Basis") * 2',
    });
    await expect(
      properties.delete({ propertyId: basis, userId: ownerId, correlationId }),
    ).rejects.toMatchObject({ code: 'database_property_in_use' });
  });
});

describe('files in a FILES cell (issue #245)', () => {
  async function uploadText(input: {
    rowId: string;
    propertyId?: string | null;
    name?: string;
    userId?: string;
  }) {
    return attachments.upload({
      workspaceId,
      userId: input.userId ?? ownerId,
      documentId: input.rowId,
      propertyId: input.propertyId ?? null,
      filename: input.name ?? 'notiz.txt',
      declaredMimeType: 'text/plain',
      body: Buffer.from('Inhalt der Datei'),
      correlationId,
    });
  }

  async function setUp() {
    const collectionId = await createCollection('Dateien-Datenbank');
    const filesId = await createProperty(collectionId, 'FILES', 'Belege');
    const textId = await createProperty(collectionId, 'TEXT', 'Notiz');
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile mit Datei', values: [] },
      correlationId,
    });
    return { collectionId, filesId, textId, rowId: row.document.id };
  }

  it('puts every upload into the cell, hanging on the row and marked for the column', async () => {
    const { filesId, rowId } = await setUp();
    emitted.length = 0;

    const [first, second] = await Promise.all([
      uploadText({ rowId, propertyId: filesId, name: 'eins.txt' }),
      uploadText({ rowId, propertyId: filesId, name: 'zwei.txt' }),
    ]);

    const detail = await rows.describeDocumentRow(rowId, ownerId);
    const value = detail.row?.values.find((entry) => entry.propertyId === filesId)?.value;
    expect(Array.isArray(value) ? [...value].sort() : value).toEqual(
      [first.attachment.id, second.attachment.id].sort(),
    );
    expect(detail.row?.files?.map((file) => file.filename).sort()).toEqual([
      'eins.txt',
      'zwei.txt',
    ]);
    const stored = await prisma.attachment.findUniqueOrThrow({
      where: { id: first.attachment.id },
    });
    expect(stored.documentId).toBe(rowId);
    expect(stored.propertyId).toBe(filesId);
    expect(emitted.filter((event) => event.type === 'database.row.updated')).toHaveLength(2);
  });

  it('refuses a column that is no FILES column of the row, and a page that is no row', async () => {
    const { textId, rowId } = await setUp();
    await expect(uploadText({ rowId, propertyId: textId })).rejects.toMatchObject({
      code: 'database_files_target_invalid',
    });

    const plain = await documents.create({
      workspaceId,
      userId: ownerId,
      request: { title: 'Gewöhnliche Seite', type: 'PAGE', parentId: null },
      correlationId,
    });
    const other = await setUp();
    await expect(uploadText({ rowId: plain.id, propertyId: other.filesId })).rejects.toMatchObject({
      code: 'database_files_target_invalid',
    });
    // A column of another database is not this row's column either.
    await expect(uploadText({ rowId, propertyId: other.filesId })).rejects.toMatchObject({
      code: 'database_files_target_invalid',
    });
  });

  it('lets a guest neither upload into a cell nor write one', async () => {
    const { filesId, rowId } = await setUp();
    await expect(
      uploadText({ rowId, propertyId: filesId, userId: guestId }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('adds only files of the row to a value, and removes any', async () => {
    const { filesId, rowId } = await setUp();
    const inCell = await uploadText({ rowId, propertyId: filesId });
    const onPage = await uploadText({ rowId });
    const elsewhere = await setUp();
    const foreign = await uploadText({ rowId: elsewhere.rowId });

    await expect(
      rows.updateValues({
        rowId,
        userId: ownerId,
        request: {
          values: [{ propertyId: filesId, value: [inCell.attachment.id, foreign.attachment.id] }],
        },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_files_foreign' });

    // A file already on the row's page may join the cell.
    const joined = await rows.updateValues({
      rowId,
      userId: ownerId,
      request: {
        values: [
          {
            propertyId: filesId,
            value: [onPage.attachment.id, inCell.attachment.id, inCell.attachment.id],
          },
        ],
      },
      correlationId,
    });
    expect(joined.values.find((entry) => entry.propertyId === filesId)?.value).toEqual([
      onPage.attachment.id,
      inCell.attachment.id,
    ]);

    const emptied = await rows.updateValues({
      rowId,
      userId: ownerId,
      request: { values: [{ propertyId: filesId, value: [] }] },
      correlationId,
    });
    expect(emptied.values.find((entry) => entry.propertyId === filesId)?.value).toBeNull();
    expect(emptied.files).toEqual([]);
  });

  it('leaves a removed cell file to the sweep, and keeps one a cell still names', async () => {
    const { filesId, rowId } = await setUp();
    const kept = await uploadText({ rowId, propertyId: filesId, name: 'bleibt.txt' });
    const removed = await uploadText({ rowId, propertyId: filesId, name: 'weg.txt' });
    const pageFile = await uploadText({ rowId, name: 'seite.txt' });
    await rows.updateValues({
      rowId,
      userId: ownerId,
      request: { values: [{ propertyId: filesId, value: [kept.attachment.id] }] },
      correlationId,
    });

    const candidates = await findUnreferencedPropertyFiles(prisma, {
      before: new Date(Date.now() + 60_000),
      workspaceId,
      limit: 500,
    });
    const ids = candidates.map((file) => file.id);
    expect(ids).toContain(removed.attachment.id);
    expect(ids).not.toContain(kept.attachment.id);
    // A file only on the page is the page's, and nothing here collects it.
    expect(ids).not.toContain(pageFile.attachment.id);

    // The grace period protects a fresh one.
    const fresh = await findUnreferencedPropertyFiles(prisma, {
      before: new Date(Date.now() - 60_000),
      workspaceId,
      limit: 500,
    });
    expect(fresh.map((file) => file.id)).not.toContain(removed.attachment.id);
  });
});

describe('people in a PERSON cell (issue #314)', () => {
  async function setUp() {
    const collectionId = await createCollection('Personen-Datenbank');
    const personId = await createProperty(collectionId, 'PERSON', 'Zuständig');
    const createdById = await createProperty(collectionId, 'CREATED_BY', 'Erstellt von');
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zeile mit Person', values: [] },
      correlationId,
    });
    return { collectionId, personId, createdById, rowId: row.document.id };
  }

  async function write(rowId: string, propertyId: string, value: string[] | null) {
    return rows.updateValues({
      rowId,
      userId: ownerId,
      request: { values: [{ propertyId, value }] },
      correlationId,
    });
  }

  it('names the people a row holds, and who created it', async () => {
    const { personId, rowId } = await setUp();
    const answer = await write(rowId, personId, [guestId, ownerId]);
    expect(answer.people).toEqual([
      { id: guestId, name: 'Guest', member: true },
      { id: ownerId, name: 'Owner', member: true },
    ]);
  });

  it('refuses somebody who is not a member, and keeps somebody who left', async () => {
    const { personId, rowId } = await setUp();
    const stranger = await prisma.user.create({
      data: {
        email: `db-stranger-${Date.now().toString(36)}@exocortex.test`,
        name: 'Stranger',
        emailVerified: true,
      },
    });
    try {
      await expect(write(rowId, personId, [stranger.id])).rejects.toMatchObject({
        code: 'database_person_not_member',
      });

      await prisma.workspaceMember.create({
        data: { workspaceId, userId: stranger.id, role: 'MEMBER' },
      });
      await write(rowId, personId, [stranger.id, ownerId]);
      await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: stranger.id } });

      // Removing somebody else never fails on the person who left.
      const answer = await write(rowId, personId, [stranger.id]);
      // The row's creator is named too, by the CREATED_BY column.
      expect(answer.people).toEqual([
        { id: stranger.id, name: 'Stranger', member: false },
        { id: ownerId, name: 'Owner', member: true },
      ]);

      await prisma.user.delete({ where: { id: stranger.id } });
      const read = await rows.describeDocumentRow(rowId, ownerId);
      const value = read.row?.values.find((entry) => entry.propertyId === personId)?.value;
      expect(value).toEqual([stranger.id]);
      expect(read.row?.people?.some((person) => person.id === stranger.id)).toBe(false);
    } finally {
      await prisma.user.deleteMany({ where: { id: stranger.id } });
    }
  });

  it('sorts by the name of the first person rather than by account id', async () => {
    const { collectionId, personId, rowId } = await setUp();
    const second = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Zweite Zeile', values: [] },
      correlationId,
    });
    await write(rowId, personId, [ownerId]);
    await write(second.document.id, personId, [guestId]);
    const sorted = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { sorts: [{ propertyId: personId, direction: 'asc' }], limit: 50 },
    });
    // "Guest" before "Owner".
    expect(sorted.rows.map((row) => row.document.id)).toEqual([second.document.id, rowId]);
  });
});

describe('numbering rows in a UNIQUE_ID column (issue #339)', () => {
  async function numbers(propertyId: string): Promise<Map<string, number>> {
    const values = await prisma.documentPropertyValue.findMany({ where: { propertyId } });
    return new Map(values.map((value) => [value.documentId, Number(value.numberValue)]));
  }

  async function createRow(collectionId: string, title: string) {
    return rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title, values: [] },
      correlationId,
    });
  }

  it('numbers the rows already there in creation order, then every new one', async () => {
    const collectionId = await createCollection('Archiv');
    const first = await createRow(collectionId, 'Erste');
    const second = await createRow(collectionId, 'Zweite');
    const property = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'UNIQUE_ID', name: 'ID', config: { prefix: 'DA', startAt: 100 } },
      correlationId,
    });
    expect(property.config).toEqual({ prefix: 'DA' });
    expect(property.nextNumber).toBe(102);

    const given = await numbers(property.id);
    expect(given.get(first.document.id)).toBe(100);
    expect(given.get(second.document.id)).toBe(101);

    // Created at the same moment, still no number twice.
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, index) => createRow(collectionId, `Schnell ${index}`)),
    );
    const burstNumbers = burst.map(
      (row) => row.values.find((value) => value.propertyId === property.id)?.value,
    );
    expect(new Set(burstNumbers).size).toBe(8);
    expect([...burstNumbers].sort((a, b) => Number(a) - Number(b))).toEqual([
      102, 103, 104, 105, 106, 107, 108, 109,
    ]);
  });

  it('is read-only, except for an import naming a number nobody holds', async () => {
    const collectionId = await createCollection('Import');
    const propertyId = await createProperty(collectionId, 'UNIQUE_ID', 'ID', { prefix: 'DA' });
    const row = await createRow(collectionId, 'Neu');
    expect(row.values.find((value) => value.propertyId === propertyId)?.value).toBe(1);

    await expect(
      rows.updateValues({
        rowId: row.document.id,
        userId: ownerId,
        request: { values: [{ propertyId, value: 5 }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_unique_id_read_only' });

    const imported = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Alt', values: [{ propertyId, value: 'DA-500' }] },
      correlationId,
    });
    expect(imported.values.find((value) => value.propertyId === propertyId)?.value).toBe(500);

    const before = await prisma.document.count({ where: { parentId: collectionId } });
    await expect(
      rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: 'Doppelt', values: [{ propertyId, value: 500 }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_unique_id_taken' });
    expect(await prisma.document.count({ where: { parentId: collectionId } })).toBe(before);

    await expect(
      rows.create({
        collectionDocumentId: collectionId,
        userId: ownerId,
        request: { title: 'Falsch', values: [{ propertyId, value: 'XY-7' }] },
        correlationId,
      }),
    ).rejects.toMatchObject({ code: 'database_unique_id_invalid' });

    // The counter runs on behind the highest number.
    const next = await createRow(collectionId, 'Danach');
    expect(next.values.find((value) => value.propertyId === propertyId)?.value).toBe(501);

    // A start below what is given is lifted above it.
    const updated = await properties.update({
      propertyId,
      userId: ownerId,
      request: { config: { startAt: 10 } },
      correlationId,
    });
    expect(updated.nextNumber).toBe(502);
    expect(updated.config).toEqual({ prefix: 'DA' });
  });

  it('sorts and filters by number, and the search finds "DA-123"', async () => {
    const collectionId = await createCollection('Sortiert');
    const propertyId = await createProperty(collectionId, 'UNIQUE_ID', 'ID', {
      prefix: 'DA',
      startAt: 122,
    });
    const rowsCreated = [];
    for (const title of ['A', 'B', 'C']) rowsCreated.push(await createRow(collectionId, title));
    const target = rowsCreated[1]!;

    const sorted = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { sorts: [{ propertyId, direction: 'desc' }], limit: 20 },
    });
    expect(sorted.rows.map((row) => row.document.title)).toEqual(['C', 'B', 'A']);

    const filtered = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [{ propertyId, operator: 'equals', value: 'DA-123' }],
        },
        limit: 20,
      },
    });
    expect(filtered.rows.map((row) => row.document.id)).toEqual([target.document.id]);

    await prisma.documentSearchIndex.create({
      data: {
        documentId: target.document.id,
        workspaceId,
        title: target.document.title,
        plainText: '',
      },
    });
    const search = new PostgresSearchAdapter(prisma);
    for (const query of ['DA-123', 'da 123', 'da123']) {
      const hits = await search.search({ workspaceId, query, limit: 10, includeArchived: false });
      expect(hits[0]?.documentId).toBe(target.document.id);
    }
    const none = await search.search({
      workspaceId,
      query: 'XY-123',
      limit: 10,
      includeArchived: false,
    });
    expect(none.map((hit) => hit.documentId)).not.toContain(target.document.id);
  });

  it('gives a row moved into another database the next number there', async () => {
    const from = await createCollection('Von');
    const to = await createCollection('Nach');
    const fromId = await createProperty(from, 'UNIQUE_ID', 'ID');
    const toId = await createProperty(to, 'UNIQUE_ID', 'Nr', { startAt: 40 });
    const row = await createRow(from, 'Wandert');
    await documents.move({
      documentId: row.document.id,
      userId: ownerId,
      request: { parentId: to },
      correlationId,
    });
    expect((await numbers(toId)).get(row.document.id)).toBe(40);
    expect((await numbers(fromId)).get(row.document.id)).toBe(1);
  });
});

describe('choice values and columns by name (issue #383)', () => {
  async function setupWatchlist() {
    const collectionId = await createCollection('Filme');
    const seen = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        type: 'SELECT',
        name: 'Sehstatus',
        options: [
          { label: 'Gesehen', color: 'green' },
          { label: 'Offen', color: 'gray' },
        ],
      },
      correlationId,
    });
    const genre = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        type: 'MULTI_SELECT',
        name: 'Genre',
        options: [
          { label: 'Science Fiction', color: 'blue' },
          { label: 'Action', color: 'red' },
        ],
      },
      correlationId,
    });
    const note = await properties.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { type: 'TEXT', name: 'Notiz' },
      correlationId,
    });
    const optionId = (property: typeof seen, label: string): string => {
      const option = property.options.find((entry) => entry.label === label);
      if (option === undefined) throw new Error(`no option ${label}`);
      return option.id;
    };
    return { collectionId, seen, genre, note, optionId };
  }

  async function storedOf(rowId: string, propertyId: string) {
    return prisma.documentPropertyValue.findUnique({
      where: { documentId_propertyId: { documentId: rowId, propertyId } },
      select: { textValue: true, jsonValue: true },
    });
  }

  async function codeOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  it('stores labels as option ids and answers with ids and labels', async () => {
    const { collectionId, seen, genre, optionId } = await setupWatchlist();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        title: 'Arrival',
        values: [
          { propertyId: 'Sehstatus', value: 'gesehen' },
          { propertyId: 'genre', value: ['Science Fiction', 'Action'] },
        ],
      },
      correlationId,
    });

    expect(await storedOf(row.document.id, seen.id)).toMatchObject({
      textValue: optionId(seen, 'Gesehen'),
    });
    expect(row.values.find((entry) => entry.propertyId === genre.id)?.value).toEqual([
      optionId(genre, 'Science Fiction'),
      optionId(genre, 'Action'),
    ]);
    expect(row.options?.map((option) => option.label)).toEqual([
      'Gesehen',
      'Science Fiction',
      'Action',
    ]);

    // Read back by the row and through a query filtered by label and sorted by name.
    const read = await rows.getForDocument(row.document.id, ownerId);
    expect(read?.values.find((entry) => entry.propertyId === seen.id)?.value).toBe(
      optionId(seen, 'Gesehen'),
    );
    const found = await rows.query({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        filters: {
          combinator: 'and',
          conditions: [
            { propertyId: 'Sehstatus', operator: 'equals', value: 'Gesehen' },
            { propertyId: 'Genre', operator: 'contains', value: 'action' },
          ],
        },
        sorts: [{ propertyId: 'Sehstatus', direction: 'asc' }],
        limit: 20,
      },
    });
    expect(found.rows.map((entry) => entry.document.id)).toEqual([row.document.id]);
  });

  it('keeps every id-based write working', async () => {
    const { collectionId, seen, optionId } = await setupWatchlist();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Dune', values: [{ propertyId: seen.id, value: optionId(seen, 'Offen') }] },
      correlationId,
    });
    expect(await storedOf(row.document.id, seen.id)).toMatchObject({
      textValue: optionId(seen, 'Offen'),
    });
  });

  it('refuses a multi-value update as a whole when one value is wrong', async () => {
    const { collectionId, seen, note, optionId } = await setupWatchlist();
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { title: 'Alien', values: [{ propertyId: 'Notiz', value: 'vorher' }] },
      correlationId,
    });

    expect(
      await codeOf(
        rows.updateValues({
          rowId: row.document.id,
          userId: ownerId,
          request: {
            values: [
              { propertyId: 'Notiz', value: 'nachher' },
              { propertyId: 'Sehstatus', value: 'Gesehn' },
            ],
          },
          correlationId,
        }),
      ),
    ).toBe('database_option_unknown');
    expect(await storedOf(row.document.id, note.id)).toMatchObject({ textValue: 'vorher' });
    expect(await storedOf(row.document.id, seen.id)).toBeNull();

    // An option id of another column is just as unknown here.
    const other = await setupWatchlist();
    expect(
      await codeOf(
        rows.updateValues({
          rowId: row.document.id,
          userId: ownerId,
          request: {
            values: [{ propertyId: seen.id, value: other.optionId(other.seen, 'Gesehen') }],
          },
          correlationId,
        }),
      ),
    ).toBe('database_option_unknown');
    expect(optionId(seen, 'Gesehen')).not.toBe(other.optionId(other.seen, 'Gesehen'));
  });

  it('creates no row when a value of it is refused', async () => {
    const { collectionId } = await setupWatchlist();
    expect(
      await codeOf(
        rows.create({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: { title: 'Halb', values: [{ propertyId: 'Sehstatus', value: 'Später' }] },
          correlationId,
        }),
      ),
    ).toBe('database_option_unknown');
    expect(
      await codeOf(
        rows.create({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: { title: 'Halb', values: [{ propertyId: 'Status', value: 'Offen' }] },
          correlationId,
        }),
      ),
    ).toBe('database_property_unknown');
    expect(await prisma.document.count({ where: { parentId: collectionId } })).toBe(0);
  });

  it('refuses a label two options share once case is ignored', async () => {
    const { collectionId, seen } = await setupWatchlist();
    await properties.createOption({
      propertyId: seen.id,
      userId: ownerId,
      request: { label: 'offen', color: 'yellow' },
      correlationId,
    });
    expect(
      await codeOf(
        rows.create({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: { title: 'Zwei', values: [{ propertyId: 'Sehstatus', value: 'Offen' }] },
          correlationId,
        }),
      ),
    ).toBe('database_option_ambiguous');
  });

  it('follows a renamed option and clears the cells of a deleted one', async () => {
    const { collectionId, seen, genre, optionId } = await setupWatchlist();
    const action = optionId(genre, 'Action');
    const row = await rows.create({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: {
        title: 'Heat',
        values: [
          { propertyId: 'Sehstatus', value: 'Offen' },
          { propertyId: 'Genre', value: ['Action', 'Science Fiction'] },
        ],
      },
      correlationId,
    });
    await properties.updateOption({
      optionId: optionId(seen, 'Offen'),
      userId: ownerId,
      request: { label: 'Noch nicht' },
      correlationId,
    });
    expect(
      await codeOf(
        rows.updateValues({
          rowId: row.document.id,
          userId: ownerId,
          request: { values: [{ propertyId: 'Sehstatus', value: 'Offen' }] },
          correlationId,
        }),
      ),
    ).toBe('database_option_unknown');
    const renamed = await rows.updateValues({
      rowId: row.document.id,
      userId: ownerId,
      request: { values: [{ propertyId: 'Sehstatus', value: 'noch  nicht' }] },
      correlationId,
    });
    expect(renamed.options?.find((option) => option.propertyId === seen.id)?.label).toBe(
      'Noch nicht',
    );

    await properties.deleteOption({ optionId: action, userId: ownerId, correlationId });
    await properties.deleteOption({
      optionId: optionId(seen, 'Offen'),
      userId: ownerId,
      correlationId,
    });
    expect(await storedOf(row.document.id, genre.id)).toMatchObject({
      jsonValue: [optionId(genre, 'Science Fiction')],
    });
    expect(await storedOf(row.document.id, seen.id)).toMatchObject({ textValue: null });
  });

  it('clears a choice with an empty value and writes a batch all or nothing', async () => {
    const { collectionId, seen, optionId } = await setupWatchlist();
    const [first, second] = await Promise.all(
      ['Eins', 'Zwei'].map((title) =>
        rows.create({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: { title, values: [{ propertyId: 'Sehstatus', value: 'Offen' }] },
          correlationId,
        }),
      ),
    );
    if (first === undefined || second === undefined) throw new Error('rows missing');
    const rowIds = [first.document.id, second.document.id];

    expect(
      await codeOf(
        rows.updateMany({
          collectionDocumentId: collectionId,
          userId: ownerId,
          request: {
            rowIds,
            values: [
              { propertyId: 'Notiz', value: 'x' },
              { propertyId: 'Genre', value: ['Komödie'] },
            ],
          },
          correlationId,
        }),
      ),
    ).toBe('database_option_unknown');
    expect(
      await prisma.documentPropertyValue.count({
        where: { documentId: { in: rowIds }, property: { name: 'Notiz' } },
      }),
    ).toBe(0);

    const updated = await rows.updateMany({
      collectionDocumentId: collectionId,
      userId: ownerId,
      request: { rowIds, values: [{ propertyId: 'Sehstatus', value: 'Gesehen' }] },
      correlationId,
    });
    expect(
      updated.rows.map((row) => row.values.find((entry) => entry.propertyId === seen.id)?.value),
    ).toEqual([optionId(seen, 'Gesehen'), optionId(seen, 'Gesehen')]);

    const cleared = await rows.updateValues({
      rowId: first.document.id,
      userId: ownerId,
      request: { values: [{ propertyId: 'Sehstatus', value: '' }] },
      correlationId,
    });
    expect(cleared.values.find((entry) => entry.propertyId === seen.id)?.value).toBeNull();
  });
});
