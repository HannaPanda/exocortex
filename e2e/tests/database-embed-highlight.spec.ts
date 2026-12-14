import { expect, type Locator, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #404: a mark on an embedded database covers the database.
 *
 * A database breaks out of the reading measure, and it used to do so from
 * inside a node view element only as wide as the measure. ProseMirror draws
 * every mark on that element, so the selected block's amber field and an
 * agent's edit wash both lay as a band across the middle of the table, half
 * behind its header and half in its rows. And a click on the date in a date
 * cell landed on a `span` inside the button, which Tiptap does not count as a
 * control, so ProseMirror selected the whole database.
 *
 * The rule for which clicks stay the block's own is unit-tested in
 * `apps/web/src/components/editor/node-view-controls.test.ts`; what only a
 * browser shows is where the marks land, in every page width, with a table
 * wider than the page and scrolled sideways.
 */

// Wide enough that a database breaks out of every measure but the full one.
test.use({ storageState: storageStatePath('johanna'), viewport: { width: 1600, height: 1000 } });

test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ page, baseURL }) => {
  for (const id of created.splice(0)) {
    await page.request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

type Layout = 'narrow' | 'wide' | 'full';

/** Columns enough that the table is wider than any page. */
const TEXT_COLUMNS = 12;

interface Fixture {
  pageId: string;
  databaseTitle: string;
}

/** A database with a date column and many more, embedded between two paragraphs. */
async function pageWithDatabase(page: Page, baseURL: string, layout: Layout): Promise<Fixture> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const headers = { origin: baseURL };
  const post = async (path: string, data: unknown): Promise<{ id: string }> => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { id: string };
  };

  const databaseTitle = `Markierung ${Date.now().toString(36)}`;
  const database = await post(`/api/workspaces/${workspaceId}/documents`, {
    title: databaseTitle,
    type: 'COLLECTION',
  });
  created.push(database.id);
  const date = await post(`/api/documents/${database.id}/properties`, {
    type: 'DATE',
    name: 'Fällig',
  });
  for (let index = 1; index <= TEXT_COLUMNS; index += 1) {
    await post(`/api/documents/${database.id}/properties`, {
      type: 'TEXT',
      name: `Spalte ${String(index)}`,
    });
  }
  await post(`/api/documents/${database.id}/rows`, {
    title: 'Erste Zeile',
    values: [{ propertyId: date.id, value: '2026-12-24' }],
  });

  const host = await post(`/api/workspaces/${workspaceId}/documents`, {
    title: `Seite mit ${databaseTitle}`,
    type: 'PAGE',
  });
  created.push(host.id);
  const layoutWrite = await page.request.patch(`/api/documents/${host.id}`, {
    headers,
    data: { layout },
  });
  expect(layoutWrite.ok(), await layoutWrite.text()).toBe(true);
  await post(`/api/documents/${host.id}/content`, {
    markdown: `Oben\n\n:::database-embed ${databaseTitle}\n:::\n\nUnten\n`,
    mode: 'replace',
  });

  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${host.id}`);
  await waitForCollaboration(page);
  await expect(page.locator('.exocortex-page')).toHaveAttribute('data-layout', layout);
  await expect(frames(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(dateButton(page)).toBeVisible({ timeout: 30_000 });
  return { pageId: host.id, databaseTitle };
}

const frames = (page: Page): Locator => page.locator('.exocortex-editor .exocortex-database-embed');
const dateButton = (page: Page): Locator =>
  frames(page).first().locator('[data-slot="date-picker"]').first();

/** Scrolls a table sideways, so the frame and the rows no longer start together. */
async function scrollTableSideways(frame: Locator): Promise<void> {
  const scroller = frame.getByTestId('table-scroll');
  await scroller.evaluate((element) => {
    (element as unknown as { scrollLeft: number }).scrollLeft = 300;
  });
  await expect
    .poll(() =>
      scroller.evaluate((element) => (element as unknown as { scrollLeft: number }).scrollLeft),
    )
    .toBeGreaterThan(0);
}

async function boxOf(locator: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('The element has no box.');
  return { x: box.x, y: box.y, w: box.width, h: box.height };
}

/** The two boxes cover each other, to the pixel a browser may round by. */
async function expectFlush(mark: Locator, frame: Locator): Promise<void> {
  const [marked, framed] = [await boxOf(mark), await boxOf(frame)];
  expect(Math.abs(marked.x - framed.x), 'left edge').toBeLessThanOrEqual(1);
  expect(Math.abs(marked.y - framed.y), 'top edge').toBeLessThanOrEqual(1);
  expect(Math.abs(marked.w - framed.w), 'width').toBeLessThanOrEqual(1);
  expect(Math.abs(marked.h - framed.h), 'height').toBeLessThanOrEqual(1);
}

/** The computed style of the wash, which is the mark's `::after`. */
async function washOf(mark: Locator): Promise<{ position: string; inset: string; zIndex: string }> {
  return mark.evaluate((element) => {
    const style = (
      globalThis as unknown as {
        getComputedStyle: (
          target: unknown,
          pseudo: string,
        ) => {
          position: string;
          top: string;
          right: string;
          bottom: string;
          left: string;
          zIndex: string;
        };
      }
    ).getComputedStyle(element, '::after');
    return {
      position: style.position,
      inset: [style.top, style.right, style.bottom, style.left].join(' '),
      zIndex: style.zIndex,
    };
  });
}

for (const layout of ['narrow', 'wide', 'full'] as const) {
  test.describe(`a database on a ${layout} page (issue #404)`, () => {
    test('a click into a date cell opens the picker and marks nothing', async ({
      page,
      baseURL,
    }) => {
      await pageWithDatabase(page, baseURL as string, layout);
      await scrollTableSideways(frames(page).first());

      // The date itself, the `span` inside the button: where a person clicks.
      await dateButton(page).locator('span').click();
      await expect(page.locator('[data-slot="popover-content"]')).toBeVisible();
      await expect(page.locator('.exocortex-editor .ProseMirror-selectednode')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);

      // The frame's header still selects the block, and the mark is its frame.
      await frames(page).first().locator('.embed-title').click();
      const selected = page.locator('.exocortex-editor .ProseMirror-selectednode');
      await expect(selected).toHaveCount(1);
      await expectFlush(selected, frames(page).first());
    });

    test("an agent's change is marked flush with the database's frame", async ({
      page,
      baseURL,
    }) => {
      const { pageId, databaseTitle } = await pageWithDatabase(page, baseURL as string, layout);

      // An agent replaces the paragraph below with a second view of the same
      // database: the new block is the one the notice names.
      const below = await page
        .locator('.exocortex-editor p', { hasText: /^Unten$/ })
        .getAttribute('data-block-id');
      const write = await page.request.post(`/api/documents/${pageId}/content/block`, {
        headers: {
          origin: baseURL as string,
          'x-exocortex-agent-session': `e2e-${Date.now().toString(36)}`,
          'x-exocortex-agent-client': 'Hermes',
        },
        data: {
          blockId: below,
          markdown: `:::database-embed ${databaseTitle}\n:::\n`,
          mode: 'replace',
        },
      });
      expect(write.ok(), await write.text()).toBe(true);

      const marked = page.locator('.exocortex-editor .exocortex-agent-edit');
      await expect(marked).toHaveCount(1, { timeout: 15_000 });
      await expect(marked).toHaveAttribute('data-agent-edit', 'changed');
      await expect(frames(page)).toHaveCount(2);
      const frame = marked.locator('.exocortex-database-embed');
      await expect(frame.getByTestId('table-scroll')).toBeVisible({ timeout: 15_000 });
      await scrollTableSideways(frame);
      await expectFlush(marked, frame);
      // The wash lies over the frame, edge to edge, above the table's sticky
      // header and first column.
      expect(await washOf(marked)).toEqual({
        position: 'absolute',
        inset: '0px 0px 0px 0px',
        zIndex: '30',
      });
    });
  });
}
