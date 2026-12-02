import { expect, type Locator, type Page, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const LONG_TITLE = 'Steuerbescheid 2025 mit Anlage Kinderbetreuung und Belegen';
const MIN_WIDTH = 80;
const FIT_MAX_WIDTH = 720;
const DEFAULT_WIDTH = 180;
/** The widest a column may be dragged since issue #341. */
const MAX_WIDTH = 1600;

interface Columns {
  databaseId: string;
  /** A number column whose values are short. */
  numberId: string;
  /** A text column holding one value far longer than any column may be wide. */
  noteId: string;
}

/** A database with a long row name, a short number column and an overlong text. */
async function databaseWithContent(page: Page, baseURL: string | undefined): Promise<Columns> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const databaseId = await createDatabase(page, `Spaltenbreite ${Date.now().toString(36)}`);
  await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
  const headers = { origin: baseURL ?? '' };
  const create = async (type: string, name: string): Promise<string> => {
    const response = await page.request.post(`/api/documents/${databaseId}/properties`, {
      headers,
      data: { type, name },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const numberId = await create('NUMBER', 'Nr');
  const noteId = await create('TEXT', 'Notiz');
  for (const [title, number, note] of [
    [LONG_TITLE, 7, 'kurz'],
    ['Kurz', 12, 'Wort '.repeat(80).trim()],
  ] as const) {
    const response = await page.request.post(`/api/documents/${databaseId}/rows`, {
      headers,
      data: {
        title,
        values: [
          { propertyId: numberId, value: number },
          { propertyId: noteId, value: note },
        ],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.reload();
  await expect(page.locator('[data-testid^="database-row-"]')).toHaveCount(2, { timeout: 15_000 });
  return { databaseId, numberId, noteId };
}

/** The width the view stores for one column, or undefined while it stores none. */
async function storedWidth(
  page: Page,
  databaseId: string,
  columnKey: string,
): Promise<number | undefined> {
  const response = await page.request.get(`/api/documents/${databaseId}/views`);
  expect(response.ok(), await response.text()).toBe(true);
  const { views } = (await response.json()) as {
    views: { config: { columnWidths?: Record<string, number> } }[];
  };
  return views[0]?.config.columnWidths?.[columnKey];
}

function header(page: Page, columnKey: string): Locator {
  return page.locator(`th[data-column-key="${columnKey}"]`);
}

/** How many lines a piece of text takes on screen. */
async function lineCount(text: Locator): Promise<number> {
  return text.evaluate((element) => {
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
    return tops.size;
  });
}

test.describe('fitting a table column to its content (issue #277)', () => {
  test('a double-click, Enter and the column menu fit the width, and the view keeps it', async ({
    page,
    baseURL,
  }) => {
    const { databaseId, numberId, noteId } = await databaseWithContent(page, baseURL);

    // The long name wraps in the default width, so a fitted column is visibly
    // a different one: the whole name on one line.
    const longTitle = page.getByRole('link', { name: LONG_TITLE, exact: true });
    expect(await lineCount(longTitle)).toBeGreaterThan(1);

    // A double-click on the name column's divider.
    const titleHandle = header(page, 'title').getByTestId('column-resize');
    await header(page, 'title').hover();
    await titleHandle.dblclick();
    await expect
      .poll(() => storedWidth(page, databaseId, 'title'), { timeout: 15_000 })
      .toBeGreaterThan(DEFAULT_WIDTH);
    const titleWidth = (await storedWidth(page, databaseId, 'title')) ?? 0;
    expect(titleWidth).toBeLessThan(FIT_MAX_WIDTH);
    await expect.poll(() => lineCount(longTitle), { timeout: 15_000 }).toBe(1);
    await expect
      .poll(async () => Math.round((await header(page, 'title').boundingBox())?.width ?? 0))
      .toBe(titleWidth);

    // Enter on the focused divider of the short number column: narrower than
    // the default, never below the limit.
    await header(page, numberId).getByTestId('column-resize').focus();
    await page.keyboard.press('Enter');
    await expect
      .poll(() => storedWidth(page, databaseId, numberId), { timeout: 15_000 })
      .toBeLessThan(DEFAULT_WIDTH);
    expect((await storedWidth(page, databaseId, numberId)) ?? 0).toBeGreaterThanOrEqual(MIN_WIDTH);

    // The column menu, on a text longer than any column may be: the limit.
    await page.getByTestId(`property-menu-${noteId}`).click();
    await page.getByTestId(`column-fit-${noteId}`).click();
    await expect
      .poll(() => storedWidth(page, databaseId, noteId), { timeout: 15_000 })
      .toBe(FIT_MAX_WIDTH);

    // Stored like a dragged width: a reload shows the same columns.
    await page.reload();
    await expect(page.locator('[data-testid^="database-row-"]')).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect
      .poll(async () => Math.round((await header(page, noteId).boundingBox())?.width ?? 0))
      .toBe(FIT_MAX_WIDTH);
    expect(await lineCount(page.getByRole('link', { name: LONG_TITLE, exact: true }))).toBe(1);

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });

  test('the view menu fits every shown column at once (issue #333)', async ({ page, baseURL }) => {
    const { databaseId, numberId, noteId } = await databaseWithContent(page, baseURL);

    await page.getByTestId('view-options').click();
    await page.getByTestId('fit-all-column-widths').click();

    await expect
      .poll(() => storedWidth(page, databaseId, noteId), { timeout: 15_000 })
      .toBe(FIT_MAX_WIDTH);
    expect((await storedWidth(page, databaseId, 'title')) ?? 0).toBeGreaterThan(DEFAULT_WIDTH);
    expect((await storedWidth(page, databaseId, numberId)) ?? 0).toBeLessThan(DEFAULT_WIDTH);

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });

  test('a dragged column stays where it was let go (issue #333)', async ({ page, baseURL }) => {
    const { databaseId, numberId } = await databaseWithContent(page, baseURL);
    const column = header(page, numberId);
    await column.hover();
    const handle = await column.getByTestId('column-resize').boundingBox();
    if (handle === null) throw new Error('no divider');
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    await expect
      .poll(async () => Math.round((await column.boundingBox())?.width ?? 0))
      .toBe(DEFAULT_WIDTH + 60);

    // Every frame from the release on: the column never shows its old width.
    await column.evaluate((element) => {
      // The e2e workspace has no DOM library; the browser has these.
      const frames = globalThis as unknown as {
        requestAnimationFrame: (callback: () => void) => void;
        columnSamples: number[];
      };
      const samples: number[] = [];
      frames.columnSamples = samples;
      const until = performance.now() + 2000;
      const sample = (): void => {
        samples.push(Math.round(element.getBoundingClientRect().width));
        if (performance.now() < until) frames.requestAnimationFrame(sample);
      };
      frames.requestAnimationFrame(sample);
    });
    await page.mouse.up();
    await expect
      .poll(() => storedWidth(page, databaseId, numberId), { timeout: 15_000 })
      .toBe(DEFAULT_WIDTH + 60);
    await page.waitForTimeout(2100);
    const samples = await page.evaluate(
      () => (globalThis as unknown as { columnSamples: number[] }).columnSamples,
    );
    expect(samples.length).toBeGreaterThan(10);
    expect(samples.filter((width) => width !== DEFAULT_WIDTH + 60)).toEqual([]);

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });

  test('a column drags wider than the fit bound and keeps it after a reload (issue #341)', async ({
    page,
    baseURL,
  }) => {
    // Room to drag past 720 px without leaving the window.
    await page.setViewportSize({ width: 1920, height: 1000 });
    const { databaseId, noteId } = await databaseWithContent(page, baseURL);
    const column = header(page, noteId);
    await column.hover();
    const handle = await column.getByTestId('column-resize').boundingBox();
    if (handle === null) throw new Error('no divider');
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 600, y, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(() => storedWidth(page, databaseId, noteId), { timeout: 15_000 })
      .toBe(DEFAULT_WIDTH + 600);

    await page.reload();
    await expect
      .poll(async () => Math.round((await header(page, noteId).boundingBox())?.width ?? 0), {
        timeout: 15_000,
      })
      .toBe(DEFAULT_WIDTH + 600);

    // End on the focused divider goes to the widest a column may be.
    await header(page, noteId).getByTestId('column-resize').focus();
    await page.keyboard.press('End');
    await expect
      .poll(() => storedWidth(page, databaseId, noteId), { timeout: 15_000 })
      .toBe(MAX_WIDTH);

    await page.request.delete(`/api/documents/${databaseId}`, {
      headers: { origin: baseURL ?? '' },
    });
  });
});
