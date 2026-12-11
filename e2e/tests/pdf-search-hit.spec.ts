import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * A PDF of `pages` pages with one line of text each, written by hand with
 * correct cross-reference offsets. The text of page n is `lines[n - 1]`, in
 * the standard Helvetica, so no font has to travel in the file and pdf.js can
 * still read the words back with their positions.
 */
function pdfWithPages(lines: readonly string[]): Buffer {
  const objects: string[] = [];
  const pageIds = lines.map((_, index) => 4 + index * 2);
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${lines.length} >>`,
  );
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const [index, line] of lines.entries()) {
    const stream = `BT /F1 14 Tf 40 700 Td (${line}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index]! + 1} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** A new page holding a three-page PDF whose last page carries `marker`; the file's id. */
async function pageWithPdf(page: Page, marker: string): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), 'exo-pdf-hit-')), 'buch.pdf');
  writeFileSync(
    path,
    pdfWithPages([
      'Erste Seite ohne das gesuchte Wort',
      'Zweite Seite, auch noch nicht',
      `Hier auf Seite drei steht ${marker} mitten im Satz`,
    ]),
  );

  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await createPage(page, `PDF-Treffer ${marker}`);
  await expect(page.getByTestId('editor-surface')).toBeVisible();
  await page.getByTestId('editor-surface').click();
  await page.keyboard.type('/pdf');
  await expect(page.getByTestId('slash-option-pdf')).toBeVisible();
  await page.getByTestId('slash-option-pdf').click();
  await page.setInputFiles('[data-testid="block-file-input"]', path);

  await expect(page.locator('.exocortex-pdf-viewport [data-testid="pdf-page"]')).toHaveCount(3, {
    timeout: 60_000,
  });
  const download = page.locator('.exocortex-media-pdf a[href^="/api/attachments/"]').first();
  const href = (await download.getAttribute('href')) ?? '';
  const attachmentId = /^\/api\/attachments\/([^/]+)\/download$/.exec(href)?.[1];
  expect(attachmentId).toBeTruthy();
  return attachmentId!;
}

/** Page 3 is open in the viewer and the words on it are lit. */
async function expectOpenedAtThirdPage(page: Page): Promise<void> {
  const scroller = page.locator('.exocortex-pdf-viewport [data-testid="pdf-scroll"]');
  const third = scroller.locator('[data-testid="pdf-page"][data-page="3"]');
  await expect(third.locator('[data-testid="pdf-mark"]').first()).toBeVisible({ timeout: 30_000 });
  // The pane stands at the third page, not at the top of the file.
  await expect
    .poll(() =>
      scroller.evaluate((element) => {
        // No DOM lib in this package's tsconfig: the two numbers are read as such.
        const pane = element as unknown as { scrollTop: number };
        const target = element.querySelector('[data-page="3"]') as unknown as {
          offsetTop: number;
        } | null;
        if (target === null) return Number.POSITIVE_INFINITY;
        return Math.abs(pane.scrollTop - target.offsetTop);
      }),
    )
    .toBeLessThan(400);
  await expect(third).toBeInViewport();
}

/**
 * A search hit in a PDF opens the PDF at its page (issue #389).
 *
 * Since #387 a hit in an attached PDF names the page its words stand on. The
 * page's address now carries that page, `?datei=…&pdfseite=…&treffer=…`, and
 * the PDF block showing the file opens there with the words lit up.
 */
test.describe('PDF search hit', () => {
  test('opens the PDF at the page the hit names', async ({ page }) => {
    test.setTimeout(240_000);
    const marker = `quittenmus${Date.now().toString(36)}`;
    const attachmentId = await pageWithPdf(page, marker);

    // The text is read by the extractor and then indexed; the hit names the
    // page once both are done.
    await page.getByTestId('open-search').click();
    const input = page.getByRole('combobox');
    const hit = page.locator('[data-testid^="search-result-"]').first();
    await expect
      .poll(
        async () => {
          await input.fill('');
          await input.fill(marker);
          await page.waitForTimeout(1_500);
          if ((await hit.count()) === 0) return '';
          return (await hit.getAttribute('href')) ?? '';
        },
        { timeout: 180_000, intervals: [3_000] },
      )
      .toContain(`datei=${attachmentId}&pdfseite=3`);
    await expect(hit).toHaveAttribute('href', new RegExp(`treffer=${marker}`));

    await hit.click();
    await expect(page).toHaveURL(/pdfseite=3/);
    await expectOpenedAtThirdPage(page);
  });

  test('opens at the page on a phone as well, and not without one', async ({ page }) => {
    const marker = `birnenmus${Date.now().toString(36)}`;
    // Made at desktop width, where the page tree offers a new page; read as a phone.
    await pageWithPdf(page, marker);
    await page.setViewportSize({ width: 390, height: 844 });
    const pagePath = new URL(page.url()).pathname;
    const attachmentId = await page
      .locator('.exocortex-media-pdf a[href^="/api/attachments/"]')
      .first()
      .getAttribute('href')
      .then((href) => /^\/api\/attachments\/([^/]+)\/download$/.exec(href ?? '')?.[1] ?? '');

    // Without a place the page opens as before: the PDF at its first page.
    await page.goto(pagePath);
    const scroller = page.locator('.exocortex-pdf-viewport [data-testid="pdf-scroll"]');
    await expect(scroller.locator('[data-testid="pdf-page"]')).toHaveCount(3, { timeout: 60_000 });
    await expect(scroller.locator('[data-testid="pdf-mark"]')).toHaveCount(0);
    expect(
      await scroller.evaluate((element) => (element as unknown as { scrollTop: number }).scrollTop),
    ).toBe(0);

    await page.goto(`${pagePath}?datei=${attachmentId}&pdfseite=3&treffer=${marker}`);
    await expectOpenedAtThirdPage(page);
  });
});
