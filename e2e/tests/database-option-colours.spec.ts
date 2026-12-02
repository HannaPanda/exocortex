import { expect, type Locator, type Page, test } from '@playwright/test';

import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const COLOURS = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
] as const;

interface Colours {
  label: string;
  fill: [number, number, number];
  ink: [number, number, number];
}

/**
 * The fill and the label colour of every badge in `scope`, in sRGB. The
 * computed style may answer in oklch, so each value is painted onto a canvas
 * and read back as the pixel the screen would show.
 */
async function badgeColours(scope: Locator): Promise<Colours[]> {
  return scope.locator('[data-slot="badge"]').evaluateAll((badges) => {
    // The e2e project has no DOM library: the browser's globals are typed here.
    interface Context2d {
      fillStyle: string;
      clearRect: (x: number, y: number, w: number, h: number) => void;
      fillRect: (x: number, y: number, w: number, h: number) => void;
      getImageData: (x: number, y: number, w: number, h: number) => { data: ArrayLike<number> };
    }
    const browser = globalThis as unknown as {
      document: {
        createElement: (tag: 'canvas') => {
          width: number;
          height: number;
          getContext: (kind: '2d', options: { willReadFrequently: boolean }) => Context2d;
        };
      };
      getComputedStyle: (target: unknown) => { backgroundColor: string; color: string };
    };
    const canvas = browser.document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const toRgb = (css: string): [number, number, number] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      const { data } = context.getImageData(0, 0, 1, 1);
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    };
    return badges.map((badge) => {
      const style = browser.getComputedStyle(badge);
      return {
        label: (badge as { textContent: string | null }).textContent?.trim() ?? '',
        fill: toRgb(style.backgroundColor),
        ink: toRgb(style.color),
      };
    });
  });
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Every badge readable at WCAG AA, and the nine fills nine different colours. */
function expectReadableAndDistinct(colours: readonly Colours[], count: number): void {
  expect(colours).toHaveLength(count);
  for (const { label, fill, ink } of colours) {
    expect(contrast(fill, ink), `${label}: label on fill`).toBeGreaterThanOrEqual(4.5);
  }
  expect(new Set(colours.map(({ fill }) => fill.join(','))).size).toBe(count);
}

async function databaseWithOptions(
  page: Page,
  baseURL: string | undefined,
): Promise<{ databaseId: string; propertyId: string; optionIds: string[] }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const databaseId = await createDatabase(page, `Auswahlfarben ${Date.now().toString(36)}`);
  await expect(page.getByTestId('add-property')).toBeVisible({ timeout: 15_000 });
  const headers = { origin: baseURL ?? '' };
  const property = await page.request.post(`/api/documents/${databaseId}/properties`, {
    headers,
    data: {
      type: 'SELECT',
      name: 'Status',
      options: COLOURS.map((color) => ({ label: `Wert ${color}`, color })),
    },
  });
  expect(property.ok(), await property.text()).toBe(true);
  const created = (await property.json()) as { id: string; options: { id: string }[] };
  const optionIds = created.options.map((option) => option.id);
  for (const [index, optionId] of optionIds.entries()) {
    const response = await page.request.post(`/api/documents/${databaseId}/rows`, {
      headers,
      data: {
        title: `Zeile ${String(index + 1)}`,
        values: [{ propertyId: created.id, value: optionId }],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.reload();
  await expect(page.locator('[data-testid^="database-row-"]')).toHaveCount(COLOURS.length, {
    timeout: 15_000,
  });
  return { databaseId, propertyId: created.id, optionIds };
}

test.describe('option colours (issue #334)', () => {
  test('every option is a coloured fill with a readable label in the table, the side panel and on the board', async ({
    page,
    baseURL,
  }, testInfo) => {
    const { databaseId, propertyId } = await databaseWithOptions(page, baseURL);
    const table = page.locator('table');

    const inTable = await badgeColours(table);
    expectReadableAndDistinct(inTable, COLOURS.length);
    await table.screenshot({ path: testInfo.outputPath('table.png') });

    // The same badge in a row's side panel.
    const firstRow = page.locator('[data-testid^="database-row-"]').first();
    await firstRow.locator('td').first().hover();
    await firstRow.getByTestId('open-row-peek').click();
    const panel = page.getByTestId('row-peek');
    await expect(panel.locator('[data-slot="badge"]', { hasText: 'Wert gray' })).toBeVisible();
    const inPanel = await badgeColours(panel);
    expect(inPanel.length).toBeGreaterThan(0);
    for (const { label, fill, ink } of inPanel) {
      expect(contrast(fill, ink), `${label} in the side panel`).toBeGreaterThanOrEqual(4.5);
    }
    await page.screenshot({ path: testInfo.outputPath('side-panel.png') });
    await page.keyboard.press('Escape');

    // And as a board column's heading.
    const headers = { origin: baseURL ?? '' };
    const view = await page.request.post(`/api/documents/${databaseId}/views`, {
      headers,
      data: { type: 'BOARD', name: 'Tafel' },
    });
    expect(view.ok(), await view.text()).toBe(true);
    const { id: viewId } = (await view.json()) as { id: string };
    const grouped = await page.request.patch(`/api/documents/${databaseId}/views/${viewId}`, {
      headers,
      data: { groupByPropertyId: propertyId },
    });
    expect(grouped.ok(), await grouped.text()).toBe(true);
    await page.reload();
    await page.getByTestId(`view-tab-${viewId}`).click();
    const board = page.locator('main');
    // Grouped by Status, every option heads a column of its own.
    await expect(board.locator('[data-slot="badge"]', { hasText: 'Wert red' })).toHaveCount(1, {
      timeout: 15_000,
    });
    const onBoard = await badgeColours(board);
    for (const { label, fill, ink } of onBoard) {
      if (!label.startsWith('Wert ')) continue;
      expect(contrast(fill, ink), `${label} on the board`).toBeGreaterThanOrEqual(4.5);
    }
    await page.screenshot({ path: testInfo.outputPath('board.png') });
  });
});
