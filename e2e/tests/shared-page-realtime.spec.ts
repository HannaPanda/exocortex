import { type APIRequestContext, expect, test } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { apiSignIn, requireSeedCredentials, SEED_USERS } from '../support/fixtures';

/**
 * A reader through a grant sees a database change without reloading, and
 * hears nothing else (issue #315).
 *
 * Two accounts: Johanna owns the workspace, Stefan is no member and holds one
 * grant on one database. The frames his socket receives are recorded, because
 * the half that matters most is the one a screen cannot show: an event about
 * a page beside the grant, or after the grant is withdrawn, must not arrive
 * at all.
 */
let johannaApi: APIRequestContext;
let origin: string;

test.beforeAll(async ({ playwright, baseURL }) => {
  requireSeedCredentials();
  origin = baseURL as string;
  johannaApi = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  await apiSignIn(johannaApi, 'johanna', origin);
});

test.afterAll(async () => {
  await johannaApi.dispose();
});

async function post<T>(path: string, data: unknown, status = 201): Promise<T> {
  const response = await johannaApi.post(`${origin}${path}`, { data, headers: { origin } });
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json()) as T;
}

/** A database with one text column and one row, as Johanna. */
async function databaseWithRow(
  workspaceId: string,
  title: string,
  value: string,
): Promise<{ databaseId: string; rowId: string; propertyId: string }> {
  const { id: databaseId } = await post<{ id: string }>(
    `/api/workspaces/${workspaceId}/documents`,
    { title, type: 'COLLECTION' },
  );
  const { id: propertyId } = await post<{ id: string }>(`/api/documents/${databaseId}/properties`, {
    type: 'TEXT',
    name: 'Notiz',
  });
  // A database made through the API has no view yet, and a reader who may
  // not write cannot have the browser make one.
  await post(`/api/documents/${databaseId}/views`, { type: 'TABLE', name: 'Tabelle' });
  const row = await johannaApi.post(`${origin}/api/documents/${databaseId}/rows`, {
    data: { title: 'Zeile', values: [{ propertyId, value }] },
    headers: { origin },
  });
  expect(row.ok(), await row.text()).toBe(true);
  const { document } = (await row.json()) as { document: { id: string } };
  return { databaseId, rowId: document.id, propertyId };
}

async function writeValue(rowId: string, propertyId: string, value: string): Promise<void> {
  const response = await johannaApi.patch(`${origin}/api/documents/${rowId}/values`, {
    data: { values: [{ propertyId, value }] },
    headers: { origin },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test('a database shared with one account updates live for it, and only while shared (#315)', async ({
  browser,
}) => {
  const { id: workspaceId } = await post<{ id: string }>('/api/workspaces', {
    name: `Live-Freigabe ${Date.now().toString(36)}`,
  });
  recordWorkspace(workspaceId);
  const shared = await databaseWithRow(workspaceId, 'Geteilte Tabelle', 'erste Fassung');
  const beside = await databaseWithRow(workspaceId, 'Nicht geteilt', 'daneben');
  const { share } = await post<{ share: { id: string } }>(
    `/api/documents/${shared.databaseId}/shares`,
    { kind: 'USER', email: SEED_USERS.stefan.email, permission: 'READ', scope: 'PAGE_ONLY' },
  );

  const context = await browser.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  try {
    await apiSignIn(context.request, 'stefan', origin);
    const page = await context.newPage();
    const frames: string[] = [];
    page.on('websocket', (socket) => {
      socket.on('framereceived', (frame) => {
        if (typeof frame.payload === 'string') frames.push(frame.payload);
      });
    });
    await page.goto(`${origin}/geteilt/${shared.databaseId}`);
    await expect(page.getByText('erste Fassung')).toBeVisible({ timeout: 20_000 });

    // A change in the shared table arrives without a reload.
    await writeValue(shared.rowId, shared.propertyId, 'zweite Fassung');
    await expect(page.getByText('zweite Fassung')).toBeVisible({ timeout: 15_000 });
    expect(frames.some((frame) => frame.includes(shared.rowId))).toBe(true);

    // A change in the database beside it never reaches this socket.
    await writeValue(beside.rowId, beside.propertyId, 'daneben geändert');
    await page.waitForTimeout(3_000);
    expect(frames.filter((frame) => frame.includes(beside.databaseId))).toEqual([]);
    expect(frames.filter((frame) => frame.includes(beside.rowId))).toEqual([]);

    // Withdrawn: the socket stays open, and the next change does not arrive.
    const revoked = await johannaApi.delete(`${origin}/api/shares/${share.id}`, {
      headers: { origin },
    });
    expect(revoked.ok(), await revoked.text()).toBe(true);
    await page.waitForTimeout(1_000);
    const before = frames.length;
    await writeValue(shared.rowId, shared.propertyId, 'dritte Fassung');
    await page.waitForTimeout(4_000);
    expect(frames.slice(before).filter((frame) => frame.includes('database.row.updated'))).toEqual(
      [],
    );
  } finally {
    await context.close();
  }
});
