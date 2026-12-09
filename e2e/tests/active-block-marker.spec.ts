import { expect, type Locator, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #238: a hairline in the left margin beside the block the caret is in.
 *
 * What only a browser shows: the line stands beside the innermost text block
 * (a nested point, a table cell's paragraph, a code block's line, #338),
 * follows the caret when it moves by keyboard, goes with the focus, moves no
 * text, stays in the margin on a phone, is absent on a page that is only read, and goes when the
 * reader switches it off. Asked for, it marks only the caret's row (#370). Which block counts is unit-tested in
 * `active-block-marker.test.ts`.
 */

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const MARKDOWN = [
  '## Abschnitt mit Cursor',
  '',
  'Erster Absatz, in dem der Cursor beginnt.',
  '',
  '- Oben in der Liste',
  '  - Eine Ebene tiefer',
  '    - Ganz unten in der Liste',
  '',
  '| Spalte A | Spalte B |',
  '| --- | --- |',
  '| Zelle links | Zelle rechts |',
  '',
  '```js',
  'const eins = 1;',
  'const zwei = 2;',
  'const drei = 3;',
  '```',
  '',
  'Letzter Absatz unter allem.',
  '',
  'Ein langer Absatz, der über mehrere Zeilen läuft, damit die Leiste über markiertem Text in seiner letzten Zeile über der Zeile davor und damit über dem Strich im Rand steht, auf jeder Breite.',
  '',
].join('\n');

async function openPage(page: Page): Promise<{ workspaceId: string; documentId: string }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const created = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Cursor am Rand ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: documentId } = (await created.json()) as { id: string };
  const write = await page.request.post(`/api/documents/${documentId}/content`, {
    data: { markdown: MARKDOWN, mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
  await waitForCollaboration(page);
  await expect(paragraph(page, 'Letzter Absatz unter allem.')).toBeVisible({ timeout: 30_000 });
  return { workspaceId, documentId };
}

function paragraph(page: Page, text: string): Locator {
  return page.locator('.exocortex-editor-canvas p', { hasText: text }).last();
}

function marker(page: Page): Locator {
  return page.getByTestId('active-block-marker');
}

/** The line where it shows; none at all when it was never drawn. */
function shownMarker(page: Page): Locator {
  return page.locator('[data-testid="active-block-marker"][data-visible="true"]');
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const measured = await locator.boundingBox();
  if (measured === null) throw new Error('not laid out');
  return measured;
}

/** Where `needle` is drawn inside `block`, in page pixels. */
async function textBox(block: Locator, needle: string): Promise<Box> {
  return block.evaluate((element, text) => {
    const walker = element.ownerDocument.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(text) ?? -1;
      if (at === -1) continue;
      const range = element.ownerDocument.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    throw new Error(`${text} is not in the block`);
  }, needle);
}

/**
 * Takes the pointer off the page. A pointer resting on the caret's block shows
 * the block handle there, and the line steps back for it (issue #363); with
 * the pointer elsewhere the line is what says where the caret is.
 */
async function pointerAway(page: Page): Promise<void> {
  await page.mouse.move(1, 1);
}

/** Waits until the line stands beside `block`: same top, same height. */
async function expectBeside(page: Page, block: Locator): Promise<void> {
  await expect(marker(page)).toHaveAttribute('data-visible', 'true');
  await expect
    .poll(async () => {
      const line = await box(marker(page));
      const target = await box(block);
      // Within a pixel: the line is placed on whole pixels, the text is not.
      return Math.abs(line.y - target.y) <= 1 && Math.abs(line.height - target.height) <= 1;
    })
    .toBe(true);
}

/** Where the text column starts: the left edge of a top-level paragraph. */
async function textLeft(page: Page): Promise<number> {
  return (await box(paragraph(page, 'Erster Absatz'))).x;
}

/**
 * Issue #363: the text toolbar floats over the line, never under it. Marked by
 * keyboard at the start of the long paragraph's last line, so the handle is
 * hidden (a key hides it) and the bar stands over the line above, which the
 * line runs beside.
 */
async function expectToolbarOverLine(page: Page): Promise<void> {
  const long = paragraph(page, 'Ein langer Absatz');
  const area = await box(long);
  await page.mouse.click(area.x + 2, area.y + area.height - 8);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  const toolbar = page.getByTestId('selection-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(marker(page)).toHaveAttribute('data-visible', 'true');
  const bar = await box(toolbar);
  const line = await box(marker(page));
  // The two share pixels, or there is nothing to prove.
  expect(line.x).toBeGreaterThanOrEqual(bar.x);
  expect(line.x + line.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(line.y).toBeLessThan(bar.y + bar.height / 2);
  const onTop = await page.evaluate(
    ({ x, y }) => {
      const doc = (
        globalThis as unknown as {
          document: {
            elementFromPoint: (
              x: number,
              y: number,
            ) => { closest: (selector: string) => unknown } | null;
          };
        }
      ).document;
      return doc.elementFromPoint(x, y)?.closest('[data-testid="selection-toolbar"]') != null;
    },
    { x: line.x + line.width / 2, y: bar.y + bar.height / 2 },
  );
  expect(onTop).toBe(true);
}

test.describe('the caret marked in the margin', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterEach(async ({ request, baseURL }) => {
    await request.patch('/api/me/preferences', {
      data: { activeBlockMarker: true, activeBlockMarkerSpan: 'block' },
      headers: { origin: baseURL as string },
    });
  });

  test('stands beside the innermost block, follows the keys and goes with the focus', async ({
    page,
  }) => {
    await openPage(page);
    const first = paragraph(page, 'Erster Absatz');
    const before = await box(first);

    await first.click();
    await pointerAway(page);
    await expectBeside(page, first);
    // Nothing moved: the line is drawn beside the text, not into it.
    expect(await box(first)).toEqual(before);
    const line = await box(marker(page));
    expect(line.width).toBe(2);
    // In the seam between the disclosure lane (20 px) and the handle.
    expect(Math.round((await textLeft(page)) - (line.x + line.width))).toBe(20);
    await expect(marker(page)).toHaveCSS('pointer-events', 'none');

    // By keyboard into the list: each point is its own block, the deepest one
    // too, and the line stays at the same distance from the text column.
    await page.keyboard.press('ArrowDown');
    await expectBeside(page, paragraph(page, 'Oben in der Liste'));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const deepest = paragraph(page, 'Ganz unten in der Liste');
    await expectBeside(page, deepest);
    expect((await box(marker(page))).x).toBe(line.x);

    // A table cell's paragraph, not the table.
    const cell = paragraph(page, 'Zelle rechts');
    await cell.click();
    await pointerAway(page);
    await expectBeside(page, cell);

    // In a code block, the line the caret is on (issue #338), not the block.
    const code = page.locator('.exocortex-editor-canvas pre', { hasText: 'const zwei' });
    const zwei = await textBox(code, 'zwei');
    await page.mouse.click(zwei.x + zwei.width / 2, zwei.y + zwei.height / 2);
    await pointerAway(page);
    await expect(marker(page)).toHaveAttribute('data-visible', 'true');
    const lineHeight = await code.evaluate((element) => {
      // The e2e project has no DOM library: the browser's globals are typed here.
      const browser = globalThis as unknown as {
        getComputedStyle: (target: unknown) => { lineHeight: string };
      };
      return Number.parseFloat(browser.getComputedStyle(element).lineHeight);
    });
    await expect
      .poll(async () => {
        const line = await box(marker(page));
        return (
          line.y <= zwei.y + 1 &&
          line.y + line.height >= zwei.y + zwei.height - 1 &&
          Math.abs(line.height - lineHeight) <= 1
        );
      })
      .toBe(true);
    // One line down by keyboard: the mark follows by one line.
    const onZwei = await box(marker(page));
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(async () => Math.round((await box(marker(page))).y - onZwei.y))
      .toBe(Math.round(lineHeight));

    // A heading.
    const heading = page.locator('.exocortex-editor-canvas h2', {
      hasText: 'Abschnitt mit Cursor',
    });
    await heading.click();
    await pointerAway(page);
    await expectBeside(page, heading);

    // The focus goes elsewhere: so does the line.
    await page.locator('.exocortex-editor-canvas').evaluate((element) => {
      (element as unknown as { blur: () => void }).blur();
    });
    await expect(marker(page)).toHaveAttribute('data-visible', 'false');
    await expect(marker(page)).toHaveCSS('opacity', '0');

    // And it comes back with it.
    await paragraph(page, 'Letzter Absatz').click();
    await pointerAway(page);
    await expectBeside(page, paragraph(page, 'Letzter Absatz'));
  });

  test('lies under the text toolbar and steps back for the block handle', async ({ page }) => {
    await openPage(page);
    await expectToolbarOverLine(page);

    // The pointer on the caret's block shows the handle: the line steps back,
    // so the two never stand in the margin together.
    const first = paragraph(page, 'Erster Absatz');
    await first.click();
    await pointerAway(page);
    await expectBeside(page, first);
    const area = await box(first);
    await page.mouse.move(area.x + 40, area.y + area.height / 2);
    await expect(page.getByTestId('block-handle')).toBeVisible();
    await expect(marker(page)).toHaveAttribute('data-visible', 'false');
    // The handle at another block leaves it alone.
    const last = await box(paragraph(page, 'Letzter Absatz'));
    await page.mouse.move(last.x + 40, last.y + last.height / 2);
    await expect(marker(page)).toHaveAttribute('data-visible', 'true');
    // A key hides the handle, and the line is back while the reader writes.
    await page.mouse.move(area.x + 40, area.y + area.height / 2);
    await expect(marker(page)).toHaveAttribute('data-visible', 'false');
    await page.keyboard.press('End');
    await expectBeside(page, first);
  });

  test('marks only the caret row when the reader asks for the line (issue #370)', async ({
    page,
    request,
    baseURL,
  }) => {
    const line = await request.patch('/api/me/preferences', {
      data: { activeBlockMarkerSpan: 'line' },
      headers: { origin: baseURL as string },
    });
    expect(line.ok(), await line.text()).toBe(true);
    await openPage(page);
    const long = paragraph(page, 'Ein langer Absatz');
    const lineHeight = await long.evaluate((element) => {
      const browser = globalThis as unknown as {
        getComputedStyle: (target: unknown) => { lineHeight: string };
      };
      return Number.parseFloat(browser.getComputedStyle(element).lineHeight);
    });
    expect((await box(long)).height).toBeGreaterThan(lineHeight * 1.5);

    /** The line stands beside the row `needle` is drawn on, one row high. */
    const expectOnRowOf = async (needle: string): Promise<void> => {
      await expect(marker(page)).toHaveAttribute('data-visible', 'true');
      await expect
        .poll(async () => {
          const mark = await box(marker(page));
          const word = await textBox(long, needle);
          return (
            mark.y <= word.y + 1 &&
            mark.y + mark.height >= word.y + word.height - 1 &&
            Math.abs(mark.height - lineHeight) <= 1
          );
        })
        .toBe(true);
    };

    const start = await textBox(long, 'Ein langer');
    await page.mouse.click(start.x + 4, start.y + start.height / 2);
    await pointerAway(page);
    await expectOnRowOf('Ein langer');
    const firstRow = await box(marker(page));

    // To the end of the paragraph: the line goes down with the caret.
    const end = await textBox(long, 'Breite.');
    await page.mouse.click(end.x + end.width - 2, end.y + end.height / 2);
    await page.keyboard.press('End');
    await pointerAway(page);
    await expectOnRowOf('jeder Breite.');
    expect((await box(marker(page))).y).toBeGreaterThan(firstRow.y);

    // Writing on: once a word wraps onto a new row, the line is there with it.
    await page.keyboard.type(' Weiter geschrieben, bis der Text umbricht und hier endet');
    await expectOnRowOf('hier endet');

    // A narrower window rewraps the paragraph; the line follows the caret.
    await page.setViewportSize({ width: 900, height: 900 });
    await expectOnRowOf('hier endet');

    // Other blocks keep their own rule: a heading is one row anyway.
    const heading = page.locator('.exocortex-editor-canvas h2', {
      hasText: 'Abschnitt mit Cursor',
    });
    await heading.click();
    await pointerAway(page);
    await expectBeside(page, heading);
  });

  test('is gone when the reader switches it off', async ({ page, request, baseURL }) => {
    await openPage(page);
    const off = await request.patch('/api/me/preferences', {
      data: { activeBlockMarker: false },
      headers: { origin: baseURL as string },
    });
    expect(off.ok(), await off.text()).toBe(true);
    await page.reload();
    await waitForCollaboration(page);
    await paragraph(page, 'Erster Absatz').click();
    await page.keyboard.type(' x');
    await page.waitForTimeout(300);
    await expect(shownMarker(page)).toHaveCount(0);
  });

  test('is never there on a page that is only read', async ({ page }) => {
    const { documentId } = await openPage(page);
    const archived = await page.request.post(`/api/documents/${documentId}/archive`);
    expect(archived.ok(), await archived.text()).toBe(true);
    await page.reload();
    await expect(paragraph(page, 'Erster Absatz')).toBeVisible({ timeout: 30_000 });
    await paragraph(page, 'Erster Absatz').click();
    await page.waitForTimeout(300);
    await expect(shownMarker(page)).toHaveCount(0);
  });
});

test.describe('the caret marked in the margin, on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('stays in the margin and clear of the text', async ({ page }) => {
    await openPage(page);
    const first = paragraph(page, 'Erster Absatz');
    await first.click();
    await pointerAway(page);
    await expectBeside(page, first);
    const line = await box(marker(page));
    expect(line.x).toBeGreaterThanOrEqual(0);
    expect(line.x + line.width).toBeLessThanOrEqual((await textLeft(page)) - 16);
    const scrollWidth = await page
      .locator('.exocortex-page-scroll')
      .evaluate((element) => (element as unknown as { scrollWidth: number }).scrollWidth);
    const clientWidth = await page
      .locator('.exocortex-page-scroll')
      .evaluate((element) => (element as unknown as { clientWidth: number }).clientWidth);
    expect(scrollWidth).toBe(clientWidth);
  });

  test('lies under the text toolbar', async ({ page }) => {
    await openPage(page);
    await expectToolbarOverLine(page);
  });
});
