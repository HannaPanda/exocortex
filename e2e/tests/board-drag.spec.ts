import { devices, expect, type Locator, type Page, test } from '@playwright/test';

import { scan } from '../support/axe';
import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * Moving the cards of a board (issue #433): with a mouse between columns,
 * within one and onto "Ohne Wert", from the keyboard, with a finger, and the
 * way back when the server refuses. Each test makes its own database through
 * the API and removes it again.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

interface Board {
  databaseId: string;
  viewId: string;
  propertyId: string;
  options: Record<string, string>;
  origin: string;
}

const made: Board[] = [];

test.afterEach(async ({ request }) => {
  for (const { databaseId, origin } of made.splice(0)) {
    const headers = { origin };
    await request.post(`/api/documents/${databaseId}/archive`, { headers });
    await request.delete(`/api/documents/${databaseId}`, { headers });
  }
});

async function post<T>(page: Page, origin: string, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

/** "Offen" holds Eins, Zwei and Drei; "Erledigt" holds Vier. */
async function openBoard(page: Page, origin: string): Promise<Board> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const { id: databaseId } = await post<{ id: string }>(
    page,
    origin,
    `/api/workspaces/${workspaceId}/documents`,
    { title: `Karten ${Date.now().toString(36)}`, type: 'COLLECTION' },
  );
  const board: Board = { databaseId, viewId: '', propertyId: '', options: {}, origin };
  made.push(board);
  const path = `/api/documents/${databaseId}`;
  const property = await post<{ id: string; options: { id: string; label: string }[] }>(
    page,
    origin,
    `${path}/properties`,
    {
      type: 'SELECT',
      name: 'Status',
      options: [
        { label: 'Offen', color: 'gray' },
        { label: 'Erledigt', color: 'green' },
      ],
    },
  );
  board.propertyId = property.id;
  board.options = Object.fromEntries(property.options.map(({ id, label }) => [label, id]));
  board.viewId = (
    await post<{ id: string }>(page, origin, `${path}/views`, { type: 'BOARD', name: 'Board' })
  ).id;
  await patchView(page, board, { groupByPropertyId: property.id });
  for (const [title, value] of [
    ['Eins', 'Offen'],
    ['Zwei', 'Offen'],
    ['Drei', 'Offen'],
    ['Vier', 'Erledigt'],
  ]) {
    await post(page, origin, `${path}/rows`, {
      title,
      values: [{ propertyId: property.id, value }],
    });
  }
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${databaseId}`);
  await page.getByTestId(`view-tab-${board.viewId}`).click();
  await expect(card(page, 'Vier')).toBeVisible({ timeout: 30_000 });
  return board;
}

async function patchView(page: Page, board: Board, data: unknown): Promise<void> {
  const response = await page.request.patch(
    `/api/documents/${board.databaseId}/views/${board.viewId}`,
    { headers: { origin: board.origin }, data },
  );
  expect(response.ok(), await response.text()).toBe(true);
}

function card(page: Page, title: string): Locator {
  return page.locator('[data-board-card]').filter({ has: page.getByRole('link', { name: title }) });
}

function column(page: Page, board: Board, label: string): Locator {
  return page.getByTestId(`board-column-${board.options[label] ?? '__no_value__'}`);
}

async function expectCards(column: Locator, titles: string[]): Promise<void> {
  await expect(column.locator('[data-board-card]').getByRole('link')).toHaveText(titles);
}

/** What the server holds, as "title: column", in the database's own order. */
async function stored(page: Page, board: Board): Promise<string[]> {
  const { rows } = await post<{
    rows: {
      document: { title: string };
      values: { propertyId: string; value: unknown }[];
    }[];
  }>(page, board.origin, `/api/documents/${board.databaseId}/rows/query`, { limit: 10 });
  const labels = new Map(Object.entries(board.options).map(([label, id]) => [id, label]));
  return rows.map(({ document, values }) => {
    const value = values.find((entry) => entry.propertyId === board.propertyId)?.value;
    return `${document.title}: ${typeof value === 'string' ? labels.get(value) : '-'}`;
  });
}

async function centre(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.boundingBox();
  if (box === null) throw new Error('nothing to aim at');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Presses the card's title, the hardest place: it is a link. */
async function carryTo(page: Page, title: string, to: { x: number; y: number }): Promise<void> {
  const from = await centre(card(page, title).getByRole('link'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(page.getByTestId('board-card-ghost')).toHaveText(title);
}

test('drags cards between columns, within one and onto "Ohne Wert"', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string);
  const open = column(page, board, 'Offen');
  const done = column(page, board, 'Erledigt');

  // Above "Vier" in the other column.
  const four = await card(page, 'Vier').boundingBox();
  await carryTo(page, 'Zwei', { x: four!.x + 40, y: four!.y + 4 });
  await expect(done.getByTestId('board-drop-line')).toBeVisible();
  await page.mouse.up();
  await expectCards(done, ['Zwei', 'Vier']);
  await expectCards(open, ['Eins', 'Drei']);
  await expect
    .poll(() => stored(page, board))
    .toEqual(['Eins: Offen', 'Zwei: Erledigt', 'Drei: Offen', 'Vier: Erledigt']);
  // Letting go on a link opened nothing.
  expect(new URL(page.url()).searchParams.get('p')).toBeNull();

  // Within the column, "Drei" to the top.
  const one = await card(page, 'Eins').boundingBox();
  await carryTo(page, 'Drei', { x: one!.x + 40, y: one!.y + 4 });
  await page.mouse.up();
  await expectCards(open, ['Drei', 'Eins']);
  await expect
    .poll(() => stored(page, board))
    .toEqual(['Drei: Offen', 'Eins: Offen', 'Zwei: Erledigt', 'Vier: Erledigt']);

  // An empty column takes the card as a whole, and clears the value.
  const none = column(page, board, 'Ohne Wert');
  // It starts beyond the board's edge; holding the card there scrolls it in.
  const around = await page.getByTestId('board').boundingBox();
  await carryTo(page, 'Eins', { x: around!.x + around!.width - 20, y: one!.y + 60 });
  await expect(none).toHaveAttribute('data-drop-target', '');
  await page.mouse.up();
  await expectCards(none, ['Eins']);
  await expect.poll(() => stored(page, board)).toContain('Eins: -');

  // Escape lets go without moving; the reload shows what is stored.
  await carryTo(page, 'Vier', await centre(open));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('board-card-ghost')).toHaveCount(0);
  await page.mouse.up();
  await page.reload();
  await page.getByTestId(`view-tab-${board.viewId}`).click();
  await expectCards(done, ['Zwei', 'Vier']);
  await expectCards(open, ['Drei']);

  // A plain click still opens the card beside the board.
  await card(page, 'Vier').getByRole('link').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('p')).not.toBeNull();
});

test('moves a card from the keyboard and says where it is', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string);
  const said = page.getByTestId('board-announcement');
  const grip = card(page, 'Eins').getByTestId('board-card-grip');
  await grip.focus();
  await page.keyboard.press('Space');
  await expect(grip).toHaveAttribute('aria-pressed', 'true');
  await expect(said).toHaveText('„Eins“ aufgenommen. Spalte „Offen“, Position 1 von 3.');
  await page.keyboard.press('ArrowDown');
  await expect(said).toHaveText('Spalte „Offen“, Position 2 von 3');
  await page.keyboard.press('ArrowRight');
  await expect(said).toHaveText('Spalte „Erledigt“, Position 2 von 2');
  await scan(page, '[data-testid="board"]');

  // Escape gives it back.
  await page.keyboard.press('Escape');
  await expect(said).toHaveText(/^Verschieben abgebrochen/);
  await expectCards(column(page, board, 'Offen'), ['Eins', 'Zwei', 'Drei']);

  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(said).toHaveText('„Eins“ abgelegt. Spalte „Erledigt“, Position 2 von 2.');
  await expectCards(column(page, board, 'Erledigt'), ['Vier', 'Eins']);
  // The focus went along, so the next move starts from here.
  await expect(card(page, 'Eins').getByTestId('board-card-grip')).toBeFocused();
  await expect
    .poll(() => stored(page, board))
    .toEqual(['Zwei: Offen', 'Drei: Offen', 'Vier: Erledigt', 'Eins: Erledigt']);

  // The menu reorders without dragging.
  await card(page, 'Drei').getByRole('button', { name: 'Aktionen für diese Karte' }).click();
  await page.getByTestId('card-up').click();
  await expectCards(column(page, board, 'Offen'), ['Drei', 'Zwei']);
});

test('puts the card back and says why when the server refuses', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string);
  let release = (): void => undefined;
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/documents/*/values', async (route) => {
    await answered;
    await route.fulfill({ status: 403, json: { error: { code: 'forbidden', message: 'no' } } });
  });
  await carryTo(page, 'Zwei', await centre(card(page, 'Vier')));
  await page.mouse.up();
  // At once in the new column, although nothing has been answered yet.
  await expect(column(page, board, 'Erledigt')).toContainText('Zwei');
  release();
  await expect(page.getByTestId('board-notice')).toContainText('„Zwei“ wurde nicht verschoben');
  await expect(page.getByTestId('board-notice')).toHaveRole('alert');
  await expectCards(column(page, board, 'Offen'), ['Eins', 'Zwei', 'Drei']);
});

test('keeps the card in its new column when only its place is refused', async ({
  page,
  baseURL,
}) => {
  const board = await openBoard(page, baseURL as string);
  await page.route('**/api/documents/*/move', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'forbidden', message: 'no' } } }),
  );
  const last = await card(page, 'Vier').boundingBox();
  await carryTo(page, 'Zwei', { x: last!.x + 40, y: last!.y + last!.height + 30 });
  await page.mouse.up();
  await expect(page.getByTestId('board-notice')).toContainText('„Zwei“ liegt in der neuen Spalte');
  await expect(page.getByTestId('board-notice')).toHaveRole('alert');
  await expect(column(page, board, 'Erledigt')).toContainText('Zwei');
  await expectCards(column(page, board, 'Offen'), ['Eins', 'Drei']);
  expect(await stored(page, board)).toContain('Zwei: Erledigt');
});

test('changes only the column in a sorted view', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string);
  await patchView(page, board, { sorts: [{ propertyId: 'title', direction: 'asc' }] });
  await page.reload();
  await page.getByTestId(`view-tab-${board.viewId}`).click();
  const open = column(page, board, 'Offen');
  await expectCards(open, ['Drei', 'Eins', 'Zwei']);
  const first = await card(page, 'Drei').boundingBox();
  await carryTo(page, 'Zwei', { x: first!.x + 40, y: first!.y + 4 });
  await expect(page.getByTestId('board-drop-line')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByTestId('board-notice')).toContainText(
    'bestimmt eine Sortierung den Platz',
  );
  await expectCards(open, ['Drei', 'Eins', 'Zwei']);
});

test.describe('with a finger', () => {
  const { viewport, userAgent, deviceScaleFactor, hasTouch, isMobile } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, hasTouch, isMobile });

  test('drags a card by its grip', async ({ page, baseURL, browserName }) => {
    test.skip(browserName !== 'chromium', 'raw touches are sent through the DevTools protocol');
    const board = await openBoard(page, baseURL as string);
    const grip = card(page, 'Eins').getByTestId('board-card-grip');
    await expect(grip).toHaveCSS('opacity', '1');
    const from = await centre(grip);
    const target = await column(page, board, 'Erledigt').boundingBox();
    const width = page.viewportSize()?.width ?? 0;
    const to = { x: Math.min(target!.x + 60, width - 60), y: target!.y + 60 };
    const touch = await page.context().newCDPSession(page);
    const send = (type: string, at?: { x: number; y: number }) =>
      touch.send('Input.dispatchTouchEvent', {
        type: type as 'touchStart',
        touchPoints: at === undefined ? [] : [at],
      });
    await send('touchStart', from);
    for (let step = 1; step <= 8; step += 1) {
      await send('touchMove', {
        x: from.x + ((to.x - from.x) * step) / 8,
        y: from.y + ((to.y - from.y) * step) / 8,
      });
    }
    await expect(page.getByTestId('board-card-ghost')).toBeVisible();
    await expect(column(page, board, 'Erledigt')).toHaveAttribute('data-drop-target', '');
    await send('touchEnd');
    await expect(column(page, board, 'Erledigt')).toContainText('Eins');
    await expect.poll(() => stored(page, board)).toContain('Eins: Erledigt');
  });
});
