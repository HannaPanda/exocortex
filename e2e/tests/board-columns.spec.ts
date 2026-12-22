import { expect, type Locator, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * The columns of a board (issue #453): their height, their own order and
 * limit, hiding them and moving them. Each test makes its own database
 * through the API and removes it again.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

interface Board {
  databaseId: string;
  origin: string;
  options: Record<string, string>;
}

const made: Board[] = [];

test.afterEach(async ({ request }) => {
  for (const { databaseId, origin } of made.splice(0)) {
    const headers = { origin };
    await request.post(`/api/documents/${databaseId}/archive`, { headers });
    await request.delete(`/api/documents/${databaseId}`, { headers });
  }
});

async function send<T>(
  page: Page,
  origin: string,
  method: 'POST' | 'PATCH',
  path: string,
  data: unknown,
): Promise<T> {
  const response = await page.request.fetch(path, { method, headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

/** "Offen" holds `count` cards due in reverse order, "Erledigt" one, "In Arbeit" none. */
async function openBoard(page: Page, origin: string, count: number): Promise<Board> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const { id: databaseId } = await send<{ id: string }>(
    page,
    origin,
    'POST',
    `/api/workspaces/${workspaceId}/documents`,
    { title: `Spalten ${Date.now().toString(36)}`, type: 'COLLECTION' },
  );
  const board: Board = { databaseId, origin, options: {} };
  made.push(board);
  const path = `/api/documents/${databaseId}`;
  const status = await send<{ id: string; options: { id: string; label: string }[] }>(
    page,
    origin,
    'POST',
    `${path}/properties`,
    {
      type: 'SELECT',
      name: 'Status',
      options: [
        { label: 'Offen', color: 'gray' },
        { label: 'Erledigt', color: 'green' },
        { label: 'In Arbeit', color: 'blue' },
      ],
    },
  );
  board.options = Object.fromEntries(status.options.map(({ id, label }) => [label, id]));
  const due = await send<{ id: string }>(page, origin, 'POST', `${path}/properties`, {
    type: 'DATE',
    name: 'Fällig',
  });
  const view = await send<{ id: string }>(page, origin, 'POST', `${path}/views`, {
    type: 'BOARD',
    name: 'Board',
  });
  await send(page, origin, 'PATCH', `${path}/views/${view.id}`, { groupByPropertyId: status.id });
  for (let index = 1; index <= count; index += 1) {
    await send(page, origin, 'POST', `${path}/rows`, {
      title: `Karte ${index}`,
      values: [
        { propertyId: status.id, value: 'Offen' },
        { propertyId: due.id, value: `2026-12-${String(28 - index).padStart(2, '0')}` },
      ],
    });
  }
  await send(page, origin, 'POST', `${path}/rows`, {
    title: 'Fertige Karte',
    values: [{ propertyId: status.id, value: 'Erledigt' }],
  });
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${databaseId}`);
  await page.getByTestId(`view-tab-${view.id}`).click();
  await expect(column(page, board, 'Erledigt').getByRole('link')).toBeVisible({ timeout: 30_000 });
  return board;
}

function column(page: Page, board: Board, label: string): Locator {
  return page.getByTestId(`board-column-${board.options[label] ?? '__no_value__'}`);
}

function titles(target: Locator): Locator {
  return target.locator('[data-board-card]').getByRole('link');
}

async function openMenu(page: Page, board: Board, label: string): Promise<void> {
  await page.getByTestId(`board-column-menu-${board.options[label] ?? '__no_value__'}`).click();
}

async function columnOrder(page: Page, board: Board): Promise<string[]> {
  const labels = new Map(Object.entries(board.options).map(([label, id]) => [id, label]));
  const ids = await page
    .locator('[data-testid="board"] > [data-testid^="board-column-"]')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-testid')!.replace('board-column-', '')),
    );
  return ids.map((id) => labels.get(id) ?? '-');
}

test('draws every column down to below the last card', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const board = await openBoard(page, baseURL as string, 14);
  const open = column(page, board, 'Offen');
  const cards = open.locator('[data-board-card]');
  await expect(cards).toHaveCount(14);
  const box = await open.boundingBox();
  const last = await cards.last().boundingBox();
  const other = await column(page, board, 'Erledigt').boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(last!.y + last!.height);
  expect(other!.height).toBeCloseTo(box!.height, 0);
});

test('sorts and limits one column, and keeps both after a reload', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string, 7);
  const open = column(page, board, 'Offen');
  // A card moved before the limit is chosen must not hold the limit off.
  const second = open.locator('[data-board-card]').filter({ hasText: 'Karte 2' });
  await second.getByRole('button', { name: 'Aktionen für diese Karte' }).click();
  await page.getByRole('menuitem', { name: 'Nach oben' }).click();
  await expect(titles(open).first()).toHaveText('Karte 2');
  await openMenu(page, board, 'Offen');
  await page.getByTestId('board-column-sort').click();
  await page.getByRole('menuitemcheckbox', { name: 'Fällig' }).click();
  await expect(titles(open).first()).toHaveText('Karte 7');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await openMenu(page, board, 'Offen');
  await page.getByTestId('board-column-limit').click();
  const saved = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().includes('/views/'),
  );
  await page.getByRole('menuitemcheckbox', { name: '5 Karten' }).click();
  expect((await saved).ok()).toBe(true);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  const limited = ['Karte 7', 'Karte 6', 'Karte 5', 'Karte 4', 'Karte 3'];
  await expect(titles(open)).toHaveText(limited);
  await expect(open).toContainText('5 von 7');
  await page.reload();
  await expect(titles(open)).toHaveText(limited, { timeout: 30_000 });
  await open.getByRole('button', { name: 'Alle 7 anzeigen' }).click();
  await expect(titles(open)).toHaveCount(7);
});

test('hides a column and brings it back', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string, 1);
  await openMenu(page, board, 'Ohne Wert');
  await page.getByRole('menuitem', { name: 'Spalte ausblenden' }).click();
  await expect(column(page, board, 'Ohne Wert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Spalte „Ohne Wert“ einblenden' }).click();
  await expect(column(page, board, 'Ohne Wert')).toBeVisible();
  await expect(page.getByTestId('board-hidden-columns')).toHaveCount(0);
});

test('moves a column, which moves the option', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string, 1);
  expect(await columnOrder(page, board)).toEqual(['Offen', 'Erledigt', 'In Arbeit', '-']);
  await openMenu(page, board, 'In Arbeit');
  await page.getByRole('menuitem', { name: 'Nach links' }).click();
  await expect
    .poll(() => columnOrder(page, board))
    .toEqual(['Offen', 'In Arbeit', 'Erledigt', '-']);
});

test('keeps a card moved behind the limit in sight', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string, 6);
  await openMenu(page, board, 'Offen');
  await page.getByTestId('board-column-limit').click();
  await page.getByRole('menuitemcheckbox', { name: '5 Karten' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const open = column(page, board, 'Offen');
  await expect(titles(open)).toHaveCount(5);
  // "Fertige Karte" is the database's last row, so it lands seventh.
  await column(page, board, 'Erledigt')
    .getByRole('button', { name: 'Aktionen für diese Karte' })
    .click();
  await page.getByRole('menuitem', { name: 'Verschieben nach „Offen“' }).click();
  await expect(titles(open)).toHaveCount(7);
  await expect(titles(open).last()).toHaveText('Fertige Karte');
  await open.getByRole('button', { name: 'Weniger anzeigen' }).click();
  await expect(titles(open)).toHaveCount(5);
});

test('hides a column from the command palette', async ({ page, baseURL }) => {
  const board = await openBoard(page, baseURL as string, 1);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Spalte ausblenden');
  await page.getByRole('option', { name: 'Board-Spalte einstellen' }).click();
  await page.getByRole('option', { name: 'In Arbeit' }).click();
  await page.getByRole('option', { name: 'Spalte ausblenden' }).click();
  await expect(column(page, board, 'In Arbeit')).toHaveCount(0);
  await expect(page.getByTestId('board-hidden-columns')).toContainText('In Arbeit');
});
