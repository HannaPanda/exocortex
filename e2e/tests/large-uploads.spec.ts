import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Size of the generated file in MB. 40 by default, three parts and past the
 * 20 MB threshold; `E2E_LARGE_UPLOAD_MB` raises it for a one-off check of a
 * file of a few hundred MB against the live storage.
 */
const SIZE_MB = Number(process.env.E2E_LARGE_UPLOAD_MB ?? '40');

/**
 * That a large file goes from the browser into the storage in parts
 * (issue #272, ADR-113): the parts reach the storage's own origin (the CSP
 * and the bucket's CORS rule both allow it), the API joins them, and the
 * attachment is exactly the file that was chosen. The page is deleted at the
 * end, which removes the object from the storage again.
 */
test.describe('large uploads', () => {
  test.setTimeout(Math.max(120_000, SIZE_MB * 2_000));

  test('sends a file above 20 MB in parts and stores it whole', async ({ page, baseURL }) => {
    const directory = mkdtempSync(join(tmpdir(), 'exo-large-'));
    const path = join(directory, 'gross.pdf');
    const size = SIZE_MB * 1_024 * 1_024 + 123;
    const body = Buffer.alloc(size, 0x20);
    body.write('%PDF-1.4\n', 0);
    writeFileSync(path, body);

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Großer Upload ${Date.now().toString(36)}`);
    try {
      await page.getByTestId('editor-surface').click();
      await page.keyboard.type('/pdf');
      await expect(page.getByTestId('slash-option-pdf')).toBeVisible();
      await page.getByTestId('slash-option-pdf').click();

      const parts: number[] = [];
      page.on('response', (response) => {
        if (response.request().method() === 'PUT' && response.url().includes('partNumber=')) {
          parts.push(response.status());
        }
      });
      const completed = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/api\/large-uploads\/[^/]+\/complete$/.test(response.url()),
        { timeout: Math.max(120_000, SIZE_MB * 2_000) },
      );
      await page.setInputFiles('[data-testid="block-file-input"]', path);
      const answer = await completed;
      expect(answer.ok()).toBe(true);
      const json = (await answer.json()) as {
        attachment: { id: string; byteSize: number; mimeType: string; documentId: string };
      };
      // The size the storage joined, and the type the server read from the
      // joined file's first bytes: the file that was chosen arrived whole.
      expect(json.attachment.byteSize).toBe(size);
      expect(json.attachment.mimeType).toBe('application/pdf');
      expect(json.attachment.documentId).toBe(documentId);
      expect(parts.length).toBeGreaterThanOrEqual(2);
      expect(parts.every((status) => status === 200)).toBe(true);
    } finally {
      // Only an archived page can be deleted for good, and that removes the
      // object from the storage.
      const headers = { origin: baseURL as string };
      await page.request.post(`/api/documents/${documentId}/archive`, { headers });
      await page.request.delete(`/api/documents/${documentId}`, { headers });
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
