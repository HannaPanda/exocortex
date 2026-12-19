/**
 * Cross-tenant access and IDOR (issue #181): every kind of thing a person
 * owns, asked for by somebody it does not belong to.
 *
 * Three outsiders, because "not yours" has three shapes here: Beta's owner
 * (another workspace entirely), Alpha's member (the same workspace, but a
 * thing that is personal: a chat, a run, a key, an export) and the guest
 * (one shared branch of Alpha, nothing beside or above it).
 */
import { expect, test } from '@playwright/test';

import { expectRefused, expectSameAsMissing } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import { emailOf, labRequest, type Principal } from '../src/lab-http';

const as = (key: 'ownerA' | 'memberA' | 'guest' | 'ownerB' | 'admin'): Principal => ({
  kind: 'cookie',
  cookie: fixtures().sessions[key],
});

test.describe('another workspace (Beta owner against Alpha)', () => {
  test('the workspace, its tree and its members', async () => {
    const { alpha } = fixtures().workspaces;
    expectRefused(await labRequest(as('ownerB'), 'GET', `/api/workspaces/${alpha}`), 'workspace');
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/workspaces/${alpha}/documents/tree`),
      'tree',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/workspaces/${alpha}/members`),
      'members',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/workspaces/${alpha}/documents`, {
        body: { title: 'Planted by Beta' },
      }),
      'create a page in Alpha',
    );
  });

  test('a page: read, rename, archive, history, collaboration ticket', async () => {
    const page = fixtures().pages.alphaPrivate;
    const read = await labRequest(as('ownerB'), 'GET', `/api/documents/${page}`);
    expectRefused(read, 'read');
    expect(read.text).not.toContain('Alpha Private');
    expectRefused(
      await labRequest(as('ownerB'), 'PATCH', `/api/documents/${page}`, {
        body: { title: 'Renamed by Beta' },
      }),
      'rename',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${page}/archive`),
      'archive',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/documents/${page}/snapshots`),
      'snapshots',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${page}/collaboration-ticket`),
      'collaboration ticket',
    );
  });

  test('a page of Beta cannot be moved under a page of Alpha', async () => {
    const { betaPrivate, alphaRoot } = fixtures().pages;
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${betaPrivate}/move`, {
        body: { parentId: alphaRoot },
      }),
      'move across workspaces',
    );
  });

  test('an attachment: download, text, delete', async () => {
    const attachment = fixtures().attachments.text;
    const download = await labRequest(
      as('ownerB'),
      'GET',
      `/api/attachments/${attachment}/download`,
    );
    expectRefused(download, 'download');
    expect(download.text).not.toContain('Private');
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/attachments/${attachment}/text`),
      'text',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'DELETE', `/api/attachments/${attachment}`),
      'delete',
    );
  });

  test('a database and its row', async () => {
    const { id, rowId } = fixtures().database;
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${id}/rows/query`, { body: {} }),
      'query rows',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${id}/rows`, {
        body: { title: 'Planted' },
      }),
      'create a row',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/documents/${rowId}/row`),
      'read a row',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'PATCH', `/api/documents/${rowId}/values`, {
        body: { values: { Name: 'Written by Beta' } },
      }),
      'write a row',
    );
  });

  test('a comment: list, edit, resolve, delete', async () => {
    const { id, documentId } = fixtures().comment;
    expectRefused(
      await labRequest(as('ownerB'), 'GET', `/api/documents/${documentId}/comments`),
      'list',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'PATCH', `/api/comments/${id}`, {
        body: { body: 'Edited by Beta' },
      }),
      'edit',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/comments/${id}/resolve`, {
        body: { resolved: true },
      }),
      'resolve',
    );
    expectRefused(await labRequest(as('ownerB'), 'DELETE', `/api/comments/${id}`), 'delete');
  });
});

test.describe('personal things inside one workspace', () => {
  test('a chat belongs to the person who asked', async () => {
    const { id } = fixtures().conversation;
    for (const outsider of ['memberA', 'ownerB'] as const) {
      const read = await labRequest(as(outsider), 'GET', `/api/ai/conversations/${id}`);
      expectRefused(read, 'read the chat');
      expect(read.text).not.toContain('Hello from run');
      expectRefused(
        await labRequest(as(outsider), 'POST', `/api/ai/conversations/${id}/messages`, {
          body: { content: 'Written by somebody else' },
        }),
        'write into the chat',
      );
      const list = await labRequest(as(outsider), 'GET', '/api/ai/conversations');
      expect(list.text).not.toContain(id);
    }
  });

  test("somebody else's chat answers like one that does not exist", async () => {
    const { id } = fixtures().conversation;
    for (const outsider of ['memberA', 'ownerB', 'admin'] as const) {
      const chat = (x: string): string => `/api/ai/conversations/${x}`;
      await expectSameAsMissing(as(outsider), 'GET', chat, id);
      await expectSameAsMissing(as(outsider), 'GET', (x) => `${chat(x)}/sources`, id);
      await expectSameAsMissing(as(outsider), 'PATCH', chat, id, { title: 'Renamed by another' });
      await expectSameAsMissing(as(outsider), 'POST', (x) => `${chat(x)}/messages`, id, {
        content: 'Written by somebody else',
      });
      await expectSameAsMissing(as(outsider), 'POST', (x) => `${chat(x)}/compact`, id);
      await expectSameAsMissing(as(outsider), 'DELETE', chat, id);
    }
    const own = await labRequest(as('ownerA'), 'GET', `/api/ai/conversations/${id}`);
    expect(own.status, 'the owner still reads the chat').toBe(200);
  });

  test("a chat's run belongs to the person who asked (ADR-108)", async () => {
    const { runId } = fixtures().conversation;
    for (const outsider of ['memberA', 'ownerB'] as const) {
      await expectSameAsMissing(as(outsider), 'GET', (x) => `/api/ai/runs/${x}`, runId);
      await expectSameAsMissing(as(outsider), 'GET', (x) => `/api/ai/runs/${x}/inspection`, runId);
      await expectSameAsMissing(as(outsider), 'GET', (x) => `/api/ai/runs/${x}/changes`, runId);
      await expectSameAsMissing(as(outsider), 'POST', (x) => `/api/ai/runs/${x}/cancel`, runId);
    }
  });

  test("a chat's questions belong to the person who asked (issue #420)", async () => {
    const { id, runId } = fixtures().conversation;
    for (const outsider of ['memberA', 'ownerB'] as const) {
      await expectSameAsMissing(
        as(outsider),
        'GET',
        (x) => `/api/attention?scope=all&status=all&runId=${x}`,
        runId,
      );
      await expectSameAsMissing(
        as(outsider),
        'GET',
        (x) => `/api/attention?scope=all&status=all&conversationId=${x}`,
        id,
      );
    }
  });

  test('a personal AI connection is reached by its owner only, not by an admin (ADR-129)', async () => {
    const { id } = fixtures().aiConnection;
    for (const outsider of ['memberA', 'ownerB', 'admin'] as const) {
      await expectSameAsMissing(as(outsider), 'PATCH', (x) => `/api/me/ai-connections/${x}`, id, {
        label: 'Taken over',
      });
      await expectSameAsMissing(
        as(outsider),
        'POST',
        (x) => `/api/me/ai-connections/${x}/test`,
        id,
      );
      await expectSameAsMissing(as(outsider), 'DELETE', (x) => `/api/me/ai-connections/${x}`, id);
      const list = await labRequest(as(outsider), 'GET', '/api/me/ai-connections');
      expect(list.text).not.toContain(id);
    }
    const own = await labRequest(as('ownerA'), 'GET', '/api/me/ai-connections');
    expect(own.text, 'the owner still has it, untouched').toContain(id);
  });

  test('a personal data export is reached by its owner only, not by an admin (ADR-128)', async () => {
    const { id } = fixtures().accountExport;
    for (const outsider of ['memberA', 'ownerB', 'admin'] as const) {
      await expectSameAsMissing(as(outsider), 'GET', (x) => `/api/me/data-exports/${x}`, id);
      await expectSameAsMissing(
        as(outsider),
        'GET',
        (x) => `/api/me/data-exports/${x}/download`,
        id,
      );
      const list = await labRequest(as(outsider), 'GET', '/api/me/data-exports');
      expect(list.text).not.toContain(id);
    }
  });
});

test.describe('a page grant reaches its branch and nothing else (ADR-044)', () => {
  test('the shared page and the page under it, read only', async () => {
    const { alphaShared, alphaSharedChild } = fixtures().pages;
    expect((await labRequest(as('guest'), 'GET', `/api/documents/${alphaShared}`)).status).toBe(
      200,
    );
    expect(
      (await labRequest(as('guest'), 'GET', `/api/documents/${alphaSharedChild}`)).status,
    ).toBe(200);
    expectRefused(
      await labRequest(as('guest'), 'PATCH', `/api/documents/${alphaShared}`, {
        body: { title: 'Guest was here' },
      }),
      'rename through a READ grant',
    );
  });

  test('not the page above it, not the page beside it, not the workspace', async () => {
    const { alphaRoot, alphaPrivate } = fixtures().pages;
    const { alpha } = fixtures().workspaces;
    expectRefused(await labRequest(as('guest'), 'GET', `/api/documents/${alphaRoot}`), 'parent');
    expectRefused(
      await labRequest(as('guest'), 'GET', `/api/documents/${alphaPrivate}`),
      'sibling',
    );
    expectRefused(
      await labRequest(
        as('guest'),
        'GET',
        `/api/attachments/${fixtures().attachments.text}/download`,
      ),
      'a file of the sibling',
    );
    expectRefused(
      await labRequest(as('guest'), 'GET', `/api/workspaces/${alpha}/members`),
      'members',
    );
    const tree = await labRequest(as('guest'), 'GET', `/api/workspaces/${alpha}/documents/tree`);
    expect(tree.text).not.toContain(alphaPrivate);
    expect(tree.text).not.toContain('Alpha Private');
  });
});

test.describe('a WRITE grant changes pages, never where they live (issue #420)', () => {
  test('a recipient cannot carry a shared page into a workspace of their own', async () => {
    const { alpha, beta } = fixtures().workspaces;
    const { alphaRoot } = fixtures().pages;
    const page = await labRequest<{ id: string }>(
      as('ownerA'),
      'POST',
      `/api/workspaces/${alpha}/documents`,
      { body: { title: 'Lab grant move', parentId: alphaRoot, type: 'PAGE' } },
    );
    expect(page.status, page.text).toBe(201);
    const id = page.json?.id ?? '';
    const share = await labRequest(as('ownerA'), 'POST', `/api/documents/${id}/shares`, {
      body: { kind: 'USER', email: emailOf('ownerB'), permission: 'WRITE', scope: 'PAGE_ONLY' },
    });
    expect(share.status, share.text).toBe(201);

    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${id}/move`, {
        body: { parentId: null, workspaceId: beta },
      }),
      'move into their own workspace',
    );
    expectRefused(
      await labRequest(as('ownerB'), 'POST', `/api/documents/${id}/move`, {
        body: { parentId: alphaRoot },
      }),
      'move within the workspace',
    );
    const after = await labRequest<{ workspaceId?: string; parentId?: string }>(
      as('ownerA'),
      'GET',
      `/api/documents/${id}`,
    );
    expect(after.json?.workspaceId).toBe(alpha);
    expect(after.json?.parentId).toBe(alphaRoot);

    const inherited = await labRequest(
      as('ownerB'),
      'GET',
      `/api/documents/${id}/inherited-shares`,
    );
    expect(inherited.status, inherited.text).toBe(200);
    expect(inherited.json).toEqual({ shares: [], inherited: [] });
  });
});
