import { type APIResponse, expect, type Page, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const ROWS = 250;
const WAITING = 60;

interface Rows {
  rows: { document: { id: string } }[];
  nextCursor?: string | null;
}

async function answered<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

/**
 * A database with 250 rows. Fifty are created and the rest are copies, which
 * the batch route makes a hundred at a time.
 */
async function databaseWithManyRows(page: Page, baseURL: string | undefined) {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const databaseId = await createDatabase(page, `Viele Zeilen ${Date.now().toString(36)}`);
  await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
  const headers = { origin: baseURL ?? '' };
  const send = { post: (path: string, data: object) => page.request.post(path, { headers, data }) };
  const base = `/api/documents/${databaseId}`;

  const ids: string[] = [];
  for (let index = 0; index < 25; index += 1) {
    const row = await answered<Rows['rows'][number]>(
      await send.post(`${base}/rows`, { title: `Zeile ${String(index)}`, values: [] }),
    );
    ids.push(row.document.id);
  }
  while (ids.length < ROWS) {
    const copies = await answered<Rows>(
      await send.post(`${base}/rows/duplicate`, {
        rowIds: ids.slice(0, Math.min(100, ROWS - ids.length)),
      }),
    );
    ids.push(...copies.rows.map((row) => row.document.id));
  }

  // In the order the table shows them, page by page.
  const ordered: string[] = [];
  let cursor: string | null | undefined;
  do {
    const answer = await answered<Rows>(
      await send.post(`${base}/rows/query`, { limit: 100, ...(cursor ? { cursor } : {}) }),
    );
    ordered.push(...answer.rows.map((row) => row.document.id));
    cursor = answer.nextCursor;
  } while (cursor);
  expect(new Set(ordered).size).toBe(ROWS);
  expect(ordered).toHaveLength(ROWS);

  const status = await answered<{ id: string }>(
    await send.post(`${base}/properties`, { type: 'SELECT', name: 'Status' }),
  );
  const option = await answered<{ id: string }>(
    await send.post(`${base}/properties/${status.id}/options`, { label: 'Wartet', color: 'blue' }),
  );
  // Only rows a view that stops at the first hundred never sees.
  await answered(
    await page.request.patch(`${base}/rows/values`, {
      headers,
      data: {
        rowIds: ordered.slice(-WAITING),
        values: [{ propertyId: status.id, value: option.id }],
      },
    }),
  );
  return { base, ordered, statusId: status.id, optionId: option.id, headers };
}

test.describe('a database with more rows than one page (issue #447)', () => {
  test('table, gallery and board show every row', async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const { base, ordered, statusId, optionId, headers } = await databaseWithManyRows(
      page,
      baseURL,
    );
    const board = await answered<{ id: string }>(
      await page.request.post(`${base}/views`, { headers, data: { type: 'BOARD', name: 'Brett' } }),
    );
    await answered(
      await page.request.patch(`${base}/views/${board.id}`, {
        headers,
        data: { groupByPropertyId: statusId },
      }),
    );
    await answered(
      await page.request.post(`${base}/views`, {
        headers,
        data: { type: 'GALLERY', name: 'Bilder' },
      }),
    );
    await page.reload();

    // The table: the first hundred, a line saying there are more, then the rest.
    const rows = page.locator('[data-testid^="database-row-"]');
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('more-rows')).toContainText('es gibt weitere');
    await expect(page.getByTestId('select-all-rows')).toHaveAccessibleName(
      'Alle geladenen Zeilen auswählen',
    );
    const scroller = page.getByTestId('table-scroll');
    await expect(async () => {
      await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      expect(await rows.count()).toBe(ROWS);
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId('more-rows')).toHaveCount(0);

    // A change behind the first hundred leaves the reader where they are.
    const before = await scroller.evaluate((element) => element.scrollTop);
    const read = page.waitForResponse((response) => response.url().endsWith('/rows/query'));
    await answered(
      await page.request.patch(`${base}/rows/values`, {
        headers,
        data: { rowIds: [ordered.at(-1)], values: [{ propertyId: statusId, value: null }] },
      }),
    );
    await read;
    await expect(page.getByTestId(`database-row-${ordered.at(-1) ?? ''}`)).not.toContainText(
      'Wartet',
    );
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(before);
    await expect(rows).toHaveCount(ROWS);

    // The board: the column whose cards all lie behind the first hundred.
    await page.getByRole('tab', { name: 'Brett' }).click();
    await expect(
      page
        .getByTestId(`board-column-${optionId}`)
        .locator('[data-testid^="board-card-"]:not([data-testid="board-card-grip"])'),
    ).toHaveCount(WAITING - 1, { timeout: 30_000 });
    await expect(page.getByTestId('more-rows')).toHaveCount(0);

    await page.getByRole('tab', { name: 'Bilder' }).click();
    const strip = page.getByTestId('more-rows');
    await expect(strip).toBeVisible({ timeout: 15_000 });
    await strip.scrollIntoViewIfNeeded();
    const box = await strip.boundingBox();
    await page.mouse.move((box?.x ?? 0) + 200, (box?.y ?? 0) - 40);
    await expect(async () => {
      await page.mouse.wheel(0, 20_000);
      expect(await page.getByTestId('more-rows').count()).toBe(0);
    }).toPass({ timeout: 30_000 });
  });

  test('a change to many rows costs a few refreshes, not one per row', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const { base, ordered, statusId, optionId, headers } = await databaseWithManyRows(
      page,
      baseURL,
    );
    await page.reload();
    const rows = page.locator('[data-testid^="database-row-"]');
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    await expect(async () => {
      await page
        .getByTestId('table-scroll')
        .evaluate((element) => element.scrollTo(0, element.scrollHeight));
      expect(await rows.count()).toBe(ROWS);
    }).toPass({ timeout: 30_000 });

    let reads = 0;
    const refused: number[] = [];
    page.on('response', (response) => {
      if (!response.url().endsWith('/rows/query')) return;
      reads += 1;
      if (!response.ok()) refused.push(response.status());
    });
    for (let start = 0; start < ROWS; start += 100) {
      await answered(
        await page.request.patch(`${base}/rows/values`, {
          headers,
          data: {
            rowIds: ordered.slice(start, start + 100),
            values: [{ propertyId: statusId, value: optionId }],
          },
        }),
      );
    }
    await expect(rows.filter({ hasText: 'Wartet' })).toHaveCount(ROWS, { timeout: 60_000 });
    expect(refused).toEqual([]);
    expect(reads).toBeLessThan(40);
  });

  test('a selection of more than a hundred rows goes into the trash', async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const { base, headers } = await databaseWithManyRows(page, baseURL);
    await page.reload();
    const rows = page.locator('[data-testid^="database-row-"]');
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    await expect(async () => {
      await page
        .getByTestId('table-scroll')
        .evaluate((element) => element.scrollTo(0, element.scrollHeight));
      expect(await rows.count()).toBe(ROWS);
    }).toPass({ timeout: 30_000 });
    await page.getByTestId('select-all-rows').click();
    await expect(page.getByTestId('selection-count')).toContainText(String(ROWS));

    // An action that stops partway says so, and keeps only the rest selected.
    let requests = 0;
    await page.route('**/rows/duplicate', async (route) => {
      requests += 1;
      await route.fulfill(requests === 1 ? { json: { rows: [] } } : { status: 500, json: {} });
    });
    await page.getByTestId('selection-duplicate').click();
    await expect(page.getByTestId('row-action-notice')).toContainText('Nur 100 Zeilen sind fertig');
    await expect(page.getByTestId('selection-count')).toContainText('150');
    await page.unroute('**/rows/duplicate');
    await page.getByTestId('row-action-notice').getByRole('button').click();
    await page.getByTestId('select-all-rows').click();
    await expect(page.getByTestId('selection-count')).toContainText(String(ROWS));

    await page.getByTestId('selection-trash').click();
    await page.getByTestId('destructive-confirm-button').click();
    await expect(rows).toHaveCount(0, { timeout: 90_000 });
    // Empty, not failed: the refreshes of 250 events stay under the rate limit.
    await expect(page.getByTestId('table-scroll')).toBeVisible();
    // Next's own route announcer is an alert too, an empty one.
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
    const left = await answered<Rows>(
      await page.request.post(`${base}/rows/query`, { headers, data: { limit: 100 } }),
    );
    expect(left.rows).toHaveLength(0);
  });
});
