import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const MIB = 1_024 * 1_024;

interface StorageRow {
  workspaceId: string;
  totalBytes: number;
  limitBytes: number | null;
  ownLimit: boolean;
}

/**
 * The storage limit per workspace (issue #272, step 1c), against a running
 * deployment: an admin gives the workspace a limit just above what it holds,
 * an ordinary upload and the start of a large upload that would pass it are
 * refused with `storage_limit_reached`, and the admin page shows the limit as
 * the workspace's own. The limit is removed again in any case; nothing is
 * stored, so the page created is the only thing to clean up.
 */
test.describe('storage limit per workspace', () => {
  test('refuses an upload past the limit and shows the limit on the admin page', async ({
    page,
    baseURL,
  }) => {
    const headers = { origin: baseURL as string };
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const workspaceId = /\/arbeitsbereich\/([a-z0-9]+)/.exec(page.url())?.[1] ?? '';
    const documentId = await createPage(page, `Speichergrenze ${Date.now().toString(36)}`);

    const report = async (): Promise<StorageRow> => {
      const response = await page.request.get('/api/admin/storage');
      expect(response.ok()).toBe(true);
      const json = (await response.json()) as { workspaces: StorageRow[] };
      const row = json.workspaces.find((candidate) => candidate.workspaceId === workspaceId);
      expect(row).toBeDefined();
      return row!;
    };

    const before = await report();
    expect(before.ownLimit).toBe(false);
    // Whole MiB above what the workspace holds, and at least 1 MiB of room.
    const limitBytes = (Math.ceil(before.totalBytes / MIB) + 1) * MIB;
    try {
      const set = await page.request.patch('/api/admin/storage/limit', {
        headers,
        data: { workspaceId, limitBytes },
      });
      expect(set.ok()).toBe(true);
      expect(await report()).toMatchObject({ limitBytes, ownLimit: true });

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
        details: { limitBytes: number; requestedBytes: number };
      };
      expect(refusal.code).toBe('storage_limit_reached');
      expect(refusal.details).toMatchObject({ limitBytes, requestedBytes: body.byteLength });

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

      await page.goto('/admin/speicher');
      const row = page.getByTestId('storage-workspace-row').filter({
        has: page.getByTestId('storage-limit-edit'),
        hasText: 'eigene',
      });
      await expect(row).toHaveCount(1);
      await row.getByTestId('storage-limit-edit').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
    } finally {
      await page.request.patch('/api/admin/storage/limit', {
        headers,
        data: { workspaceId, limitBytes: null },
      });
      await page.request.post(`/api/documents/${documentId}/archive`, { headers });
      await page.request.delete(`/api/documents/${documentId}`, { headers });
    }
    expect(await report()).toMatchObject({ ownLimit: false });
  });
});
