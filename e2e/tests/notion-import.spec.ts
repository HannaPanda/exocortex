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

interface Property {
  id: string;
  name: string;
  type: string;
  options: { id: string; label: string }[];
}

interface Row {
  document: { id: string; title: string };
  values: { propertyId: string; value: unknown }[];
}

/**
 * The Notion import end to end (issue #390, ADR-115): the ZIP goes up from
 * the dialog, the worker reads it from the storage and shows the tree, a
 * subtree is left out, the pages arrive below a new page with their text, the
 * database arrives as a database with typed columns and its rows as pages,
 * the picture and the PDF arrive as attachments shown where Notion showed
 * them, links point at the new pages and a self-relation becomes a
 * relation (stage 3). The target page is deleted at the end, which takes the
 * imported pages, their files and the ZIP with it.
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
      await expect(dialog.getByTestId('notion-import-summary')).toContainText('7 Seiten', {
        timeout: 60_000,
      });
      const tree = dialog.getByTestId('notion-import-tree');
      await expect(tree.getByText('Projekte', { exact: true })).toBeVisible();
      await expect(tree.getByText('Notizen', { exact: true })).toBeVisible();
      await tree.getByRole('checkbox', { name: 'Archiv', exact: true }).click();
      // The file filter offers the two types the export holds.
      await expect(dialog.getByTestId('notion-import-file-type')).toHaveCount(2);
      await dialog.getByTestId('notion-import-start').click();

      await expect(dialog.getByTestId('notion-import-status')).toHaveText('Fertig', {
        timeout: 120_000,
      });
      await expect(dialog.getByTestId('notion-import-progress')).toContainText('8 von 8');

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
        ['DATABASE', 'Aufgaben', 'IMPORTED'],
        ['FILE', 'diagramm.png', 'IMPORTED'],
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
      // Stage 3: the link is a reference to the new page, the picture an attachment.
      expect(projectText).toContain('[[Alpha]]');
      expect(projectText).toMatch(/!\[[^\]]*\]\(\/api\/attachments\/[a-z0-9]+\/download\)/);
      const alphaText = await markdown(below[0]?.documentId);
      expect(alphaText).toContain('Aufgabe eins');
      expect(alphaText).toContain('[x](y.md)');
      expect(alphaText).toMatch(/:::pdf \/api\/attachments\/[a-z0-9]+\/download Bericht\.pdf/);
      expect(alphaText).toContain('Alt (nicht importiert)');
      const notesText = await markdown(byTitle.get('Notizen')?.documentId);
      expect(notesText).toContain('[[Alpha]]');
      // The reference carries the identity of the imported page, not a title lookup.
      await expect
        .poll(
          async () => {
            const links = (await (
              await page.request.get(
                `/api/documents/${byTitle.get('Notizen')?.documentId ?? ''}/links`,
              )
            ).json()) as { outgoing: { target: { id: string } | null }[] };
            return links.outgoing.map((link) => link.target?.id ?? null);
          },
          { timeout: 30_000 },
        )
        .toContain(below[0]?.documentId);

      // The database: columns typed from the CSV with every row (`_all.csv`),
      // the rows' pages with their own text and without the value lines.
      const databaseId = below[1]?.documentId ?? '';
      const properties = (
        (await (await page.request.get(`/api/documents/${databaseId}/properties`)).json()) as {
          properties: Property[];
        }
      ).properties;
      expect(properties.map((property) => [property.name, property.type])).toEqual([
        ['Status', 'SELECT'],
        ['Tags', 'MULTI_SELECT'],
        ['Fällig', 'DATE'],
        ['Erledigt', 'CHECKBOX'],
        ['Punkte', 'NUMBER'],
        ['Link', 'URL'],
        ['Zuständig', 'TEXT'],
        ['Verwandt', 'RELATION'],
      ]);
      const column = new Map(properties.map((property) => [property.name, property]));
      const rows = (
        (await (
          await page.request.post(`/api/documents/${databaseId}/rows/query`, {
            headers,
            data: {},
          })
        ).json()) as { rows: Row[] }
      ).rows;
      expect(rows.map((row) => row.document.title).sort()).toEqual([
        'Ohne Seite',
        'Zeile eins',
        'Zeile zwei',
      ]);
      const first = rows.find((row) => row.document.title === 'Zeile eins');
      const valueOf = (name: string): unknown =>
        first?.values.find((value) => value.propertyId === column.get(name)?.id)?.value;
      const label = (name: string, id: unknown): string | undefined =>
        column.get(name)?.options.find((option) => option.id === id)?.label;
      expect(label('Status', valueOf('Status'))).toBe('Offen');
      expect((valueOf('Tags') as string[]).map((id) => label('Tags', id))).toEqual([
        'Haus',
        'Garten',
      ]);
      expect(valueOf('Punkte')).toBe(3);
      expect(valueOf('Erledigt')).toBe(false);
      expect(valueOf('Link')).toBe('https://example.org/eins');
      expect(valueOf('Zuständig')).toBe('Stefan');
      const second = rows.find((row) => row.document.title === 'Zeile zwei');
      expect(valueOf('Verwandt')).toEqual([second?.document.id]);
      expect(String(valueOf('Fällig'))).toMatch(/^2026-12-1[01]/);
      const rowText = await markdown(first?.document.id);
      expect(rowText).toContain('Der eigene Text der ersten Zeile.');
      expect(rowText).not.toContain('Status: Offen');

      await dialog.getByTestId('notion-import-open-root').click();
      await expect(page.getByTestId('document-title')).toHaveValue(/^Notion-Import /);
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await page.request.post(`/api/documents/${targetId}/archive`, { headers });
      await page.request.delete(`/api/documents/${targetId}`, { headers });
    }
  });
});
