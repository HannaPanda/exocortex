import { type APIRequestContext, expect, request, test } from '@playwright/test';

import { createPage, requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const MIB = 1_024 * 1_024;
const GIB = 1_024 * MIB;
const LIMIT_KEY = 'attachments.workspaceStorageLimitBytes';

/**
 * An `exo_` token of a global admin, for the half of these tests only an
 * admin can set up: the seeded accounts are deliberately no admins. Without
 * it the admin half is skipped and the owner half still runs.
 */
const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN ?? '';

async function adminRequest(baseURL: string): Promise<APIRequestContext> {
  // Without cookies of its own: inside a test the context inherits the
  // project's storage state, and the owner's session would win over the token.
  return request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

/**
 * The storage limit per workspace (issue #272, steps 1c and 1d), against a
 * running deployment, in the seeded owner's workspace.
 *
 * Step 1d: a workspace's limit is an admin's alone. Its owner sees it in the
 * workspace's settings and cannot set, change or remove it there, nor through
 * the admin route. Step 1c: with a limit an admin set (1 MiB, the
 * smallest the route takes) and a file twice that, an ordinary upload and the start of a large upload are
 * refused with `storage_limit_reached`. Every limit set here is removed in
 * any case; nothing is stored, so the page created is the only thing to
 * clean up.
 */
test.describe('storage limit per workspace', () => {
  test("refuses the owner setting or removing the workspace's limit (1d)", async ({
    page,
    baseURL,
  }) => {
    const headers = { origin: baseURL as string };
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const settingsPath = `/api/workspaces/${workspaceId}/settings`;

    const before = (await (await page.request.get(settingsPath)).json()) as {
      editableKeys: string[];
      adminHeldKeys: string[];
    };
    expect(before.adminHeldKeys).toContain(LIMIT_KEY);
    expect(before.editableKeys).not.toContain(LIMIT_KEY);

    for (const data of [{ [LIMIT_KEY]: 1 }, { [LIMIT_KEY]: 0 }, { reset: [LIMIT_KEY] }]) {
      const refused = await page.request.patch(settingsPath, { headers, data });
      expect(refused.status()).toBe(403);
      expect(((await refused.json()) as { code: string }).code).toBe('setting_admin_only');
    }
    // The admin route, which `exo_storage_limit_set` calls, is closed too.
    const admin = await page.request.patch('/api/admin/storage/limit', {
      headers,
      data: { workspaceId, limitBytes: null },
    });
    expect(admin.status()).toBe(403);

    // In the browser the row is shown and cannot be changed.
    await page.goto(`/arbeitsbereich/${workspaceId}?einstellungen=overrides`);
    const row = page.getByTestId(`setting-row-${LIMIT_KEY}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    // The "no limit" switch is a Base UI control a disabled fieldset does not
    // reach, so it is asked on its own; the amount and unit are native.
    await expect(row.getByRole('switch')).toBeDisabled();
    await expect(row.getByRole('spinbutton')).toBeDisabled();
    await expect(page.getByTestId(`workspace-setting-status-${LIMIT_KEY}`)).toBeVisible();
  });

  test('refuses an upload past a limit an admin set, and the owner cannot lift it', async ({
    page,
    baseURL,
  }) => {
    test.skip(ADMIN_TOKEN === '', 'needs E2E_ADMIN_TOKEN, an exo_ token of a global admin');
    const headers = { origin: baseURL as string };
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = workspaceIdFrom(page);
    const documentId = await createPage(page, `Speichergrenze ${Date.now().toString(36)}`);
    const settingsPath = `/api/workspaces/${workspaceId}/settings`;
    const admin = await adminRequest(baseURL as string);

    try {
      const set = await admin.patch('/api/admin/storage/limit', {
        data: { workspaceId, limitBytes: MIB },
      });
      expect(set.status(), await set.text()).toBe(200);

      const seen = (await (await page.request.get(settingsPath)).json()) as {
        settings: Record<string, unknown>;
        overriddenKeys: string[];
      };
      expect(seen.settings[LIMIT_KEY]).toBe(MIB);
      expect(seen.overriddenKeys).toContain(LIMIT_KEY);

      // Neither removing nor raising it is the owner's.
      for (const data of [{ reset: [LIMIT_KEY] }, { [LIMIT_KEY]: GIB }]) {
        const refused = await page.request.patch(settingsPath, { headers, data });
        expect(refused.status()).toBe(403);
      }

      // Twice the limit, so the refusal does not depend on what is stored.
      const body = Buffer.alloc(2 * MIB, 0x20);
      body.write('%PDF-1.4\n', 0);
      const upload = await page.request.post(`/api/workspaces/${workspaceId}/attachments`, {
        headers,
        multipart: {
          documentId,
          file: { name: 'zu-gross.pdf', mimeType: 'application/pdf', buffer: body },
        },
      });
      expect(upload.status()).toBe(409);
      const refusal = (await upload.json()) as {
        code: string;
        details: { limitBytes: number; usedBytes: number; requestedBytes: number };
      };
      expect(refusal.code).toBe('storage_limit_reached');
      expect(refusal.details).toMatchObject({ limitBytes: MIB, requestedBytes: body.byteLength });
      expect(refusal.details.usedBytes).toBeGreaterThanOrEqual(0);

      const large = await page.request.post(`/api/workspaces/${workspaceId}/large-uploads`, {
        headers,
        data: {
          documentId,
          propertyId: null,
          filename: 'gross.pdf',
          byteSize: 40 * MIB,
          mimeType: 'application/pdf',
        },
      });
      expect(large.status()).toBe(409);
      expect(((await large.json()) as { code: string }).code).toBe('storage_limit_reached');
    } finally {
      await admin.patch('/api/admin/storage/limit', { data: { workspaceId, limitBytes: null } });
      await admin.dispose();
      await page.request.post(`/api/documents/${documentId}/archive`, { headers });
      await page.request.delete(`/api/documents/${documentId}`, { headers });
    }

    const after = (await (await page.request.get(settingsPath)).json()) as {
      settings: Record<string, unknown>;
      overriddenKeys: string[];
    };
    expect(after.overriddenKeys).not.toContain(LIMIT_KEY);
  });
});
