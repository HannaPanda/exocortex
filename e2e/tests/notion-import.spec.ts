import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** A small export laid out the way Notion writes one ("Markdown & CSV"). */
const FIXTURE = resolve(__dirname, '../fixtures/notion-export');

interface ImportEntry {
  id: string;
  kind: string;
  title: string;
  status: string;
  documentId: string | null;
  errorCode: string | null;
}

/**
 * The Notion import end to end (issue #390, ADR-115): the ZIP goes up from
 * the dialog, the worker reads it from the storage and shows the tree, a
 * subtree is left out, and the pages arrive below a new page with their text
 * while the database and the file wait for a later stage. The target page is
 * deleted at the end, which takes the imported pages and the ZIP with it.
 */
test.describe('Notion import', () => {
  test.setTimeout(180_000);

  test('previews an export, leaves a subtree out and imports the pages', async ({
    page,
    baseURL,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), 'exo-notion-'));
    const zip = join(directory, 'Notion-Export.zip');
    execFileSync('zip', ['-qr', zip, '.'], { cwd: FIXTURE });

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const targetId = await createPage(page, `Notion-Ziel ${Date.now().toString(36)}`);
    const headers = { origin: baseURL as string };
    try {
      await page.getByTestId('document-actions').click();
      await page.getByTestId('open-notion-import').click();
      const dialog = page.getByTestId('notion-import-dialog');
      await expect(dialog).toBeVisible();

      const created = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && response.url().endsWith('/notion-imports'),
      );
      await page.setInputFiles('[data-testid="notion-import-file"]', zip);
      const importId = ((await (await created).json()) as { import: { id: string } }).import.id;

      // The worker read the archive: the summary and the top of the tree.
      await expect(dialog.getByTestId('notion-import-summary')).toContainText('6 Seiten', {
        timeout: 60_000,
      });
      const tree = dialog.getByTestId('notion-import-tree');
      await expect(tree.getByText('Projekte', { exact: true })).toBeVisible();
      await expect(tree.getByText('Notizen', { exact: true })).toBeVisible();
      await tree.getByRole('checkbox', { name: 'Archiv', exact: true }).click();
      await dialog.getByTestId('notion-import-start').click();

      await expect(dialog.getByTestId('notion-import-status')).toHaveText('Fertig', {
        timeout: 120_000,
      });
      await expect(dialog.getByTestId('notion-import-progress')).toContainText('3 von 3');

      const answer = await page.request.get(`/api/notion-imports/${importId}/entries`);
      const top = ((await answer.json()) as { entries: ImportEntry[] }).entries;
      const byTitle = new Map(top.map((entry) => [entry.title, entry]));
      expect(byTitle.get('Archiv')?.status).toBe('EXCLUDED');
      expect(byTitle.get('Notizen')?.status).toBe('IMPORTED');
      const projects = byTitle.get('Projekte');
      expect(projects?.status).toBe('IMPORTED');

      const below = (
        (await (
          await page.request.get(
            `/api/notion-imports/${importId}/entries?parentId=${projects?.id ?? ''}`,
          )
        ).json()) as { entries: ImportEntry[] }
      ).entries;
      expect(below.map((entry) => [entry.kind, entry.title, entry.status])).toEqual([
        ['PAGE', 'Alpha', 'IMPORTED'],
        ['DATABASE', 'Aufgaben', 'SKIPPED'],
        ['FILE', 'diagramm.png', 'SKIPPED'],
      ]);

      // The text arrived through the Markdown import, links into the export
      // kept as their words.
      const markdown = async (documentId: string | null | undefined): Promise<string> => {
        const response = await page.request.get(
          `/api/documents/${documentId ?? ''}/export/markdown`,
        );
        return ((await response.json()) as { markdown: string }).markdown;
      };
      const projectText = await markdown(projects?.documentId);
      expect(projectText).toContain('**Projekte**');
      expect(projectText).not.toContain('.md)');
      const alphaText = await markdown(below[0]?.documentId);
      expect(alphaText).toContain('Aufgabe eins');
      expect(alphaText).toContain('[x](y.md)');

      await dialog.getByTestId('notion-import-open-root').click();
      await expect(page.getByTestId('document-title')).toHaveValue(/^Notion-Import /);
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await page.request.post(`/api/documents/${targetId}/archive`, { headers });
      await page.request.delete(`/api/documents/${targetId}`, { headers });
    }
  });
});
