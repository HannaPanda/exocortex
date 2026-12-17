import { describe, expect, it } from 'vitest';

import {
  accountRecord,
  aiConnectionRecord,
  aiRunRecord,
  apiTokenRecord,
  calendarAccountRecord,
  commentRecord,
  conversationRecord,
  grantedShareRecord,
  loginMethodRecord,
  pagePath,
  pageRecord,
  preferencesRecord,
  pushDeviceRecord,
  receivedShareRecord,
  sessionRecord,
  type ShareRow,
} from './records';

/**
 * The archive's records (issue #150, ADR-128): what a person gets about
 * themselves, and above all what they never get, a secret or somebody else.
 * Every row handed in here carries the secrets its table really holds, and
 * the assertion is on the serialised JSON, so a field cannot hide in a
 * nested object either.
 */

const at = new Date('2026-12-01T10:00:00.000Z');
const SECRET = 'SECRET-VALUE-THAT-MUST-NOT-APPEAR';

function serialised(value: unknown): string {
  return JSON.stringify(value);
}

describe('credentials stay behind', () => {
  it('names a session without its token', () => {
    const row = {
      id: 's1',
      createdAt: at,
      updatedAt: at,
      expiresAt: at,
      ipAddress: '203.0.113.7',
      userAgent: 'Firefox',
      token: SECRET,
    };
    const record = sessionRecord(row);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ id: 's1', ipAddress: '203.0.113.7', userAgent: 'Firefox' });
  });

  it('says whether a password exists, never the hash or a provider token', () => {
    const record = loginMethodRecord({
      providerId: 'credential',
      createdAt: at,
      updatedAt: at,
      password: SECRET,
      ...{ accessToken: SECRET, refreshToken: SECRET, idToken: SECRET },
    } as Parameters<typeof loginMethodRecord>[0]);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ provider: 'credential', hasPassword: true });
  });

  it('names an API token without its hash or its prefix', () => {
    const record = apiTokenRecord({
      id: 't1',
      name: 'Claude Code',
      scopes: ['read', 'write'],
      pageScoped: false,
      createdAt: at,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      ...{ tokenHash: SECRET, prefix: SECRET },
    } as Parameters<typeof apiTokenRecord>[0]);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ name: 'Claude Code', scopes: ['read', 'write'] });
  });

  it('names a push device by its service, never its address or keys', () => {
    const record = pushDeviceRecord({
      id: 'p1',
      label: 'Handy',
      endpoint: `https://push.example.org/send/${SECRET}`,
      kinds: ['CALENDAR'],
      createdAt: at,
      lastSeenAt: at,
      lastDeliveredAt: null,
      ...{ p256dh: SECRET, auth: SECRET },
    } as Parameters<typeof pushDeviceRecord>[0]);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ pushService: 'push.example.org', kinds: ['calendar'] });
  });

  it('names a calendar account without its secret or credential reference', () => {
    const record = calendarAccountRecord({
      id: 'c1',
      workspaceId: 'w1',
      provider: 'CALDAV',
      displayName: 'Privat',
      username: 'me@example.org',
      baseUrl: 'https://dav.example.org',
      credentialRef: SECRET,
      enabled: true,
      lastSyncedAt: null,
      createdAt: at,
      updatedAt: at,
      ...{ secretCiphertext: SECRET, secretIv: SECRET, secretAuthTag: SECRET },
    } as Parameters<typeof calendarAccountRecord>[0]);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ ownPassword: false, username: 'me@example.org' });
  });

  it('names an AI connection by its hint and never its key (issue #406)', () => {
    const record = aiConnectionRecord(
      {
        id: 'aic1',
        provider: 'synthetic',
        label: 'Mein Abo',
        hint: 'wxyz',
        status: 'ACTIVE',
        purposes: ['chat', 'title'],
        createdAt: at,
        updatedAt: at,
        lastUsedAt: null,
        statusChangedAt: null,
        ...{ secretCiphertext: SECRET, secretIv: SECRET, secretAuthTag: SECRET },
      } as Parameters<typeof aiConnectionRecord>[0],
      ['other', 'aic1'],
    );
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({
      provider: 'synthetic',
      keyHint: 'wxyz',
      status: 'active',
      chatOrder: 2,
    });
  });

  it('keeps a link share’s token out, encrypted or not', () => {
    const row = {
      id: 'sh1',
      workspaceId: 'w1',
      documentId: 'd1',
      documentTitle: 'Plan',
      kind: 'LINK',
      permission: 'READ',
      scope: 'PAGE_ONLY',
      granteeId: null,
      createdAt: at,
      expiresAt: null,
      revokedAt: null,
      ...{ tokenHash: SECRET, tokenCiphertext: SECRET, tokenPrefix: SECRET },
    } as ShareRow;
    expect(serialised(grantedShareRecord(row, true))).not.toContain(SECRET);
  });
});

describe('other people stay behind', () => {
  const share: ShareRow = {
    id: 'sh2',
    workspaceId: 'w1',
    documentId: 'd1',
    documentTitle: 'Plan',
    kind: 'USER',
    permission: 'EDIT',
    scope: 'SUBTREE',
    granteeId: 'other-user',
    createdAt: at,
    expiresAt: null,
    revokedAt: null,
  };

  it('names the grantee of a share by id only', () => {
    const record = grantedShareRecord(share, true);
    expect(record.granteeId).toBe('other-user');
    expect(Object.keys(record)).not.toContain('granteeEmail');
    expect(Object.keys(record)).not.toContain('granteeName');
  });

  it('never names who granted a received share', () => {
    const record = receivedShareRecord(share);
    expect(serialised(record)).not.toContain('other-user');
    expect(Object.keys(record)).not.toContain('createdById');
  });

  it('drops the title of a withdrawn share', () => {
    expect(receivedShareRecord({ ...share, revokedAt: at }).documentTitle).toBeNull();
  });

  it('keeps the person’s own comment but not the page’s text once access is gone', () => {
    const row = {
      id: 'k1',
      workspaceId: 'w-gone',
      documentId: 'd1',
      documentTitle: 'Interne Strategie',
      parentId: 'someone-elses-comment',
      blockId: 'b1',
      anchorText: 'vertraulicher Absatz',
      body: 'Mein eigener Kommentar',
      createdAt: at,
      updatedAt: at,
      editedAt: null,
      resolvedAt: null,
    };
    const gone = commentRecord(row, false);
    expect(gone).toMatchObject({ body: 'Mein eigener Kommentar', withheld: 'no_current_access' });
    expect(serialised(gone)).not.toContain('Interne Strategie');
    expect(serialised(gone)).not.toContain('vertraulicher Absatz');

    const readable = commentRecord(row, true);
    expect(readable).toMatchObject({
      documentTitle: 'Interne Strategie',
      replyTo: 'someone-elses-comment',
    });
  });

  it('carries the person’s and the assistant’s words, never what a tool read', () => {
    const record = conversationRecord(
      {
        id: 'c1',
        workspaceId: 'w1',
        documentId: null,
        title: 'Planung',
        createdAt: at,
        lastMessageAt: at,
        archivedAt: null,
        messages: [
          {
            id: 'm0',
            role: 'SYSTEM',
            content: 'system prompt',
            toolName: null,
            isSummary: false,
            createdAt: at,
          },
          {
            id: 'm1',
            role: 'USER',
            content: 'Fasse zusammen',
            toolName: null,
            isSummary: false,
            createdAt: at,
          },
          {
            id: 'm2',
            role: 'TOOL',
            content: 'Kommentar von Bernd: geheim',
            toolName: 'exo_comment_list',
            isSummary: false,
            createdAt: at,
          },
          {
            id: 'm3',
            role: 'ASSISTANT',
            content: 'Zusammenfassung',
            toolName: null,
            isSummary: false,
            createdAt: at,
          },
        ],
      },
      true,
    );
    const text = serialised(record);
    expect(text).toContain('Fasse zusammen');
    expect(text).toContain('Zusammenfassung');
    expect(text).toContain('exo_comment_list');
    expect(text).not.toContain('Bernd');
    expect(text).not.toContain('system prompt');
  });

  it('withholds a chat from a workspace the person left, keeping only its numbers', () => {
    const record = conversationRecord(
      {
        id: 'c2',
        workspaceId: 'w-gone',
        documentId: null,
        title: 'Vertraulich',
        createdAt: at,
        lastMessageAt: at,
        archivedAt: null,
        messages: [
          {
            id: 'm1',
            role: 'USER',
            content: 'Frage',
            toolName: null,
            isSummary: false,
            createdAt: at,
          },
        ],
      },
      false,
    );
    expect(record).toMatchObject({ messageCount: 1, messages: [], title: null });
    expect(serialised(record)).not.toContain('Vertraulich');
  });

  it('withholds the title of a page the person can no longer read', () => {
    const page = {
      documentId: 'd9',
      workspaceId: 'w1',
      workspaceSlug: 'team',
      title: 'Fremder Titel',
      type: 'PAGE',
      createdAt: at,
      updatedAt: at,
      archived: false,
      access: 'share' as const,
    };
    expect(pageRecord(page, { skipped: 'no_access' }).title).toBeNull();
    expect(pageRecord(page, { path: 'pages/shared/x-d9.md' }).access).toBe('share');
    expect(pageRecord(page, { path: 'pages/team/x-d9.md' }).title).toBe('Fremder Titel');
  });
});

describe('the account', () => {
  const user = {
    id: 'u1',
    name: 'Testperson',
    email: 'test@exocortex.test',
    emailVerified: true,
    image: null,
    role: 'USER',
    disabledAt: null,
    createdAt: at,
    updatedAt: at,
    locale: 'de',
    chatModels: ['a/b'],
    overviewLayout: { blocks: [] },
    timeZone: null,
    knowledgeMapAppearance: { glow: 0.4, labels: 'hover' },
  };

  it('splits the account from its preferences', () => {
    expect(accountRecord(user)).toMatchObject({ email: 'test@exocortex.test', role: 'user' });
    const preferences = preferencesRecord(user);
    expect(preferences).toEqual({
      locale: 'de',
      chatModels: ['a/b'],
      overviewLayout: { blocks: [] },
      timeZone: null,
      // The knowledge map's appearance is a column of the account (ADR-084).
      knowledgeMapAppearance: { glow: 0.4, labels: 'hover' },
    });
  });

  it('carries the numbers of a run and nothing of its prompt', () => {
    const record = aiRunRecord({
      id: 'r1',
      kind: 'CHAT',
      status: 'SUCCEEDED',
      workspaceId: 'w1',
      documentId: null,
      conversationId: 'c1',
      provider: 'openrouter',
      model: 'some/model',
      createdAt: at,
      startedAt: at,
      finishedAt: at,
      durationMs: 1200,
      toolCalls: 2,
      inputTokens: 100,
      outputTokens: 50,
      cachedInputTokens: null,
      reasoningTokens: 10,
      providerCostMicroUsd: null,
      estimatedCostMicroUsd: 42,
      connectionId: null,
      billingScope: 'SYSTEM',
      routingReason: 'policy',
      errorCode: null,
      ...{ messages: [{ role: 'user', content: SECRET }], resultText: SECRET },
    } as Parameters<typeof aiRunRecord>[0]);
    expect(serialised(record)).not.toContain(SECRET);
    expect(record).toMatchObject({ costMicroUsd: 42, costEstimated: true, model: 'some/model' });
  });
});

describe('pagePath', () => {
  const page = {
    documentId: 'doc123',
    workspaceId: 'w1',
    workspaceSlug: '../etc',
    title: 'x',
    type: 'PAGE',
    createdAt: at,
    updatedAt: at,
    archived: false,
    access: 'membership' as const,
  };

  it('never leaves its folder, whatever the slug or file name say', () => {
    const path = pagePath(page, '../../passwd.md');
    expect(path).toBe('pages/etc/passwd-doc123.md');
    expect(path.split('/')).not.toContain('..');
  });

  it('falls back to a name when nothing usable is left', () => {
    expect(pagePath({ ...page, workspaceSlug: '///' }, '...md')).toBe(
      'pages/workspace/seite-doc123.md',
    );
  });
});
