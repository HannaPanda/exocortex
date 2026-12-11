import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const MIB = 1_024 * 1_024;
const LIMIT_KEY = 'attachments.workspaceStorageLimitBytes';

/**
 * The storage limit per workspace (issue #272, step 1c), against a running
 * deployment. The seeded accounts are no global admins, so the limit is set
 * the way a workspace owner sets one: in the workspace's own settings, under
 * the deployment's ceiling (none by default). One byte is below what the
 * workspace already holds, so every upload is past it: an ordinary upload and
 * the start of a large upload are refused with `storage_limit_reached`, and
 * the admin routes stay closed to the owner. The limit is reset in any case;
 * nothing is stored, so the page created is the only thing to clean up.
 */
test.describe('storage limit per workspace', () => {
  test('refuses an upload past the workspace limit, before anything is stored', async ({
    page,
    baseURL,
  }) => {
    const headers = { origin: baseURL as string };
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = /\/arbeitsbereich\/([a-z0-9]+)/.exec(page.url())?.[1] ?? '';
    const documentId = await createPage(page, `Speichergrenze ${Date.now().toString(36)}`);
    const settingsPath = `/api/workspaces/${workspaceId}/settings`;

    try {
      const set = await page.request.patch(settingsPath, { headers, data: { [LIMIT_KEY]: 1 } });
      expect(set.ok()).toBe(true);
      const resolved = (await set.json()) as { settings: Record<string, unknown> };
      expect(resolved.settings[LIMIT_KEY]).toBe(1);

      const body = Buffer.alloc(MIB, 0x20);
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
      expect(refusal.details).toMatchObject({ limitBytes: 1, requestedBytes: body.byteLength });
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

      // Setting a limit for others is the global admins' alone.
      const admin = await page.request.patch('/api/admin/storage/limit', {
        headers,
        data: { workspaceId, limitBytes: null },
      });
      expect(admin.status()).toBe(403);
    } finally {
      await page.request.patch(settingsPath, { headers, data: { reset: [LIMIT_KEY] } });
      await page.request.post(`/api/documents/${documentId}/archive`, { headers });
      await page.request.delete(`/api/documents/${documentId}`, { headers });
    }

    const after = await page.request.get(settingsPath);
    const settings = (await after.json()) as { settings: Record<string, unknown> };
    expect(settings.settings[LIMIT_KEY]).toBe(0);
  });
});
