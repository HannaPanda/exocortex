import { describe, expect, it } from 'vitest';

import {
  agentMessageRecord,
  agentSessionRecord,
  auditEntryRecord,
  canRead,
  type CellRow,
  databaseRecord,
  databaseRowRecord,
  dateReminderRecord,
  type ExportAccess,
  favoriteRecord,
  invitationRecord,
  memberMessageRecord,
  memoryCheckpointRecord,
  notionImportRecord,
  renderTemplateRecord,
  savedQueryRecord,
  templateRecord,
} from './personal-records';

/**
 * The records of stage 4 of issue #150 about the person's own arrangements,
 * messages and receipts. Rows handed in carry what their tables really hold
 * besides, a secret or somebody else's address, and the assertions are on
 * the serialised JSON, so nothing can hide in a nested object.
 */

const at = new Date('2026-12-01T10:00:00.000Z');
const SECRET = 'SECRET-VALUE-THAT-MUST-NOT-APPEAR';
const OTHER_EMAIL = 'bernd@example.org';
const serialised = (value: unknown): string => JSON.stringify(value);

const access: ExportAccess = {
  workspaces: new Set(['w-member']),
  sharedPages: new Set(['d-shared']),
};

describe('what the person can read', () => {
  it('is a member workspace, or a page a live share reaches', () => {
    expect(canRead(access, 'w-member')).toBe(true);
    expect(canRead(access, 'w-left')).toBe(false);
    expect(canRead(access, 'w-left', 'd-shared')).toBe(true);
    expect(canRead(access, 'w-left', 'd-other')).toBe(false);
    expect(canRead(access, 'w-left', null)).toBe(false);
  });
});

describe('favourites', () => {
  it('keep their order and title while the page can be read', () => {
    const record = favoriteRecord(
      {
        id: 'f1',
        documentId: 'd1',
        createdAt: at,
        document: { workspaceId: 'w-member', title: 'Liste' },
      },
      2,
      access,
    );
    expect(record).toEqual({
      documentId: 'd1',
      workspaceId: 'w-member',
      title: 'Liste',
      position: 2,
      createdAt: at.toISOString(),
    });
  });

  it('name a page in a workspace the person left by id only', () => {
    const record = favoriteRecord(
      {
        id: 'f1',
        documentId: 'd9',
        createdAt: at,
        document: { workspaceId: 'w-left', title: 'Fremd' },
      },
      1,
      access,
    );
    expect(record).toMatchObject({ title: null, withheld: 'no_current_access' });
    expect(serialised(record)).not.toContain('Fremd');
  });

  it('keep the title of a page reached through a share', () => {
    const record = favoriteRecord(
      {
        id: 'f1',
        documentId: 'd-shared',
        createdAt: at,
        document: { workspaceId: 'w-left', title: 'Geteilt' },
      },
      1,
      access,
    );
    expect(record.title).toBe('Geteilt');
  });
});

describe('saved queries', () => {
  it('carry the question, never an answer', () => {
    const record = savedQueryRecord({
      id: 'q1',
      workspaceId: 'w-member',
      name: 'Offene Aufgaben',
      description: null,
      icon: null,
      iconColor: null,
      definition: { text: 'offen', underDocumentId: 'd1' },
      display: { layout: 'list' },
      inSidebar: true,
      createdAt: at,
      updatedAt: at,
      ...{ updatedById: 'other-user', results: SECRET },
    } as Parameters<typeof savedQueryRecord>[0]);
    expect(record).toMatchObject({
      name: 'Offene Aufgaben',
      smartView: true,
      definition: { text: 'offen', underDocumentId: 'd1' },
    });
    expect(serialised(record)).not.toContain(SECRET);
    expect(serialised(record)).not.toContain('other-user');
  });
});

describe('templates', () => {
  const row = {
    documentId: 'd1',
    description: 'Für Protokolle',
    titlePattern: 'Protokoll {{date}}',
    targetParentId: 'd0',
    useCount: 4,
    lastUsedAt: at,
    createdAt: at,
    updatedAt: at,
  };

  it('describe a template on a readable page', () => {
    const record = templateRecord(
      { ...row, document: { workspaceId: 'w-member', title: 'Protokoll' } },
      access,
    );
    expect(record).toMatchObject({
      title: 'Protokoll',
      titlePattern: 'Protokoll {{date}}',
      useCount: 4,
    });
  });

  it('withhold the words of a template in a workspace the person left', () => {
    const record = templateRecord(
      { ...row, document: { workspaceId: 'w-left', title: 'Protokoll' } },
      access,
    );
    expect(record).toMatchObject({ title: null, description: null, withheld: 'no_current_access' });
    expect(serialised(record)).not.toContain('Protokoll');
  });
});

describe('date reminders', () => {
  const row = {
    id: 'r1',
    leadMinutes: 30,
    allDayHour: 9,
    createdAt: at,
    updatedAt: at,
    _count: { deliveries: 3 },
  };

  it('name the column and how often they fired', () => {
    const record = dateReminderRecord(
      {
        ...row,
        property: {
          id: 'p1',
          name: 'Fällig',
          document: { id: 'db1', workspaceId: 'w-member', title: 'Aufgaben' },
        },
      },
      access,
    );
    expect(record).toMatchObject({
      databaseTitle: 'Aufgaben',
      propertyName: 'Fällig',
      leadMinutes: 30,
      deliveries: 3,
    });
  });

  it('withhold the names in a workspace the person left', () => {
    const record = dateReminderRecord(
      {
        ...row,
        property: {
          id: 'p1',
          name: 'Fällig',
          document: { id: 'db1', workspaceId: 'w-left', title: 'Aufgaben' },
        },
      },
      access,
    );
    expect(serialised(record)).not.toContain('Aufgaben');
    expect(serialised(record)).not.toContain('Fällig');
    expect(record.withheld).toBe('no_current_access');
  });
});

describe('databases and their rows', () => {
  it('describe columns, options and views', () => {
    const record = databaseRecord({
      id: 'db1',
      workspaceId: 'w-member',
      title: 'Aufgaben',
      properties: [
        {
          id: 'p1',
          name: 'Status',
          type: 'SELECT',
          description: null,
          config: null,
          options: [{ id: 'o1', label: 'Offen', color: 'blue' }],
        },
      ],
      views: [
        {
          id: 'v1',
          name: 'Alle',
          type: 'TABLE',
          filters: [],
          sorts: [],
          groupByPropertyId: null,
          config: {},
        },
      ],
    });
    expect(record).toMatchObject({
      columns: [{ name: 'Status', type: 'select', options: [{ label: 'Offen' }] }],
      views: [{ name: 'Alle', type: 'table' }],
    });
  });

  it('give each cell by column, a choice by its label, a person by id only', () => {
    const property = (
      type: string,
      name: string,
      options: { id: string; label: string }[] = [],
    ) => ({
      id: `p-${name}`,
      name,
      type,
      documentId: 'db1',
      options,
    });
    const empty = {
      documentId: 'row1',
      textValue: null,
      numberValue: null,
      boolValue: null,
      dateValue: null,
      dateEndValue: null,
      dateAllDay: null,
      jsonValue: null,
    };
    const cells: CellRow[] = [
      {
        ...empty,
        textValue: 'o1',
        property: property('SELECT', 'Status', [{ id: 'o1', label: 'Offen' }]),
      },
      {
        ...empty,
        numberValue: { toString: () => '3.500000' },
        property: property('NUMBER', 'Punkte'),
      },
      { ...empty, jsonValue: ['u-other'], property: property('PERSON', 'Wer') },
      { ...empty, dateValue: at, dateAllDay: true, property: property('DATE', 'Fällig') },
    ];
    const record = databaseRowRecord('row1', cells);
    expect(record).toMatchObject({
      documentId: 'row1',
      databaseId: 'db1',
      cells: [
        { column: 'Status', value: [{ id: 'o1', label: 'Offen' }] },
        { column: 'Punkte', value: 3.5 },
        { column: 'Wer', value: ['u-other'] },
        { column: 'Fällig', value: { start: at.toISOString(), allDay: true } },
      ],
    });
  });
});

describe('messages', () => {
  it('keep an agent message sent to or by the person, the other side as an id', () => {
    const row = {
      id: 'm1',
      workspaceId: 'w-memory',
      senderId: 'u-other',
      recipientId: 'u-me',
      subject: 'Bitte prüfen',
      body: 'Der Build ist rot.',
      client: 'claude-code',
      projectKey: null,
      documentId: null,
      readAt: null,
      expiresAt: at,
      createdAt: at,
    };
    expect(agentMessageRecord(row, 'u-me')).toMatchObject({
      direction: 'received',
      counterpartId: 'u-other',
      body: 'Der Build ist rot.',
    });
    expect(agentMessageRecord({ ...row, senderId: 'u-me' }, 'u-me').direction).toBe('to_self');
    expect(
      agentMessageRecord({ ...row, senderId: 'u-me', recipientId: 'u-x' }, 'u-me'),
    ).toMatchObject({
      direction: 'sent',
      counterpartId: 'u-x',
    });
  });

  it('name a member message by who and when, the only things stored', () => {
    expect(
      memberMessageRecord(
        { id: 'mm1', senderId: 'u-me', recipientId: 'u-other', sentAt: at },
        'u-me',
      ),
    ).toEqual({ id: 'mm1', direction: 'sent', counterpartId: 'u-other', sentAt: at.toISOString() });
  });
});

describe('receipts', () => {
  it('name a sent invitation without the invitee address or the token', () => {
    const record = invitationRecord(
      {
        id: 'i1',
        workspaceId: 'w-member',
        workspaceRole: 'EDITOR',
        role: 'USER',
        invitedById: 'u-me',
        acceptedById: 'u-other',
        expiresAt: at,
        acceptedAt: at,
        revokedAt: null,
        declinedAt: null,
        createdAt: at,
        ...{ email: OTHER_EMAIL, tokenHash: SECRET },
      } as Parameters<typeof invitationRecord>[0],
      'u-me',
    );
    expect(record).toMatchObject({
      direction: 'sent',
      workspaceRole: 'editor',
      acceptedById: 'u-other',
    });
    expect(serialised(record)).not.toContain(OTHER_EMAIL);
    expect(serialised(record)).not.toContain(SECRET);
  });

  it('name an accepted invitation without who sent it', () => {
    const record = invitationRecord(
      {
        id: 'i1',
        workspaceId: null,
        workspaceRole: null,
        role: 'USER',
        invitedById: 'u-admin',
        acceptedById: 'u-me',
        expiresAt: at,
        acceptedAt: at,
        revokedAt: null,
        declinedAt: null,
        createdAt: at,
      },
      'u-me',
    );
    expect(record).toMatchObject({ direction: 'accepted', acceptedById: null });
    expect(serialised(record)).not.toContain('u-admin');
  });

  it('name an audit entry without its metadata', () => {
    const record = auditEntryRecord({
      id: 'a1',
      workspaceId: 'w-member',
      action: 'workspace.member_invited',
      targetType: 'invitation',
      targetId: 'i1',
      createdAt: at,
      ...{ metadata: { email: OTHER_EMAIL }, correlationId: SECRET },
    } as Parameters<typeof auditEntryRecord>[0]);
    expect(record).toMatchObject({ action: 'workspace.member_invited', targetId: 'i1' });
    expect(serialised(record)).not.toContain(OTHER_EMAIL);
    expect(serialised(record)).not.toContain(SECRET);
  });

  it('name an agent session without its credential', () => {
    const record = agentSessionRecord({
      id: 's1',
      clientLabel: 'Claude Code',
      transport: 'stdio',
      startedAt: at,
      lastSeenAt: at,
      ...{ credentialId: SECRET, externalId: SECRET },
    } as Parameters<typeof agentSessionRecord>[0]);
    expect(record).toMatchObject({ client: 'Claude Code', transport: 'stdio' });
    expect(serialised(record)).not.toContain(SECRET);
  });

  it('name a memory checkpoint by its counts, never its digests', () => {
    const record = memoryCheckpointRecord({
      id: 'c1',
      workspaceId: 'w-memory',
      sessionId: 'sess',
      client: 'hermes',
      projectKey: 'exocortex',
      messageCount: 12,
      evidenceChars: 3400,
      documentId: 'd-note',
      createdAt: at,
      ...{ digest: SECRET, messageDigests: [SECRET] },
    } as Parameters<typeof memoryCheckpointRecord>[0]);
    expect(record).toMatchObject({ messageCount: 12, noteDocumentId: 'd-note' });
    expect(serialised(record)).not.toContain(SECRET);
  });

  it('describe a Notion import and a render template the person made', () => {
    expect(
      notionImportRecord({
        id: 'n1',
        workspaceId: 'w-member',
        sourceFilename: 'Export.zip',
        sourceBytes: 1024,
        rootDocumentId: 'd1',
        status: 'DONE',
        errorCode: null,
        plannedEntries: 3,
        importedEntries: 3,
        failedEntries: 0,
        skippedEntries: 0,
        createdAt: at,
        finishedAt: at,
      }),
    ).toMatchObject({ sourceFilename: 'Export.zip', status: 'done', imported: 3 });
    expect(
      renderTemplateRecord({
        id: 't1',
        workspaceId: 'w-member',
        name: 'Brief',
        description: '',
        renderer: 'LATEX_PDF',
        source: '\\documentclass{letter}',
        variables: [],
        createdAt: at,
        updatedAt: at,
      }),
    ).toMatchObject({ name: 'Brief', renderer: 'latex_pdf', source: '\\documentclass{letter}' });
  });
});
