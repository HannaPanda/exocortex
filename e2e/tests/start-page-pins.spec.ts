import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

/**
 * A board pinned to the start page (issue #432): pinned from the view's
 * menu, shown on the start page with the database's own components, a card
 * moved there and a row opened beside it. Everything the test made is
 * removed again, the box first and then the database.
 */
test.beforeAll(() => {
  requireSeedCredentials();
});

interface Board {
  workspaceId: string;
  databaseId: string;
  viewId: string;
  propertyId: string;
  rowId: string;
}

async function boardWithCard(page: Page, origin: string): Promise<Board> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const headers = { origin };

  const created = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    headers,
    data: { title: `Angeheftet ${Date.now().toString(36)}`, type: 'COLLECTION' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: databaseId } = (await created.json()) as { id: string };

  const property = await page.request.post(`/api/documents/${databaseId}/properties`, {
    headers,
    data: {
      type: 'SELECT',
      name: 'Status',
      options: [
        { label: 'Offen', color: 'gray' },
        { label: 'Erledigt', color: 'green' },
      ],
    },
  });
  expect(property.ok(), await property.text()).toBe(true);
  const { id: propertyId } = (await property.json()) as { id: string };

  const view = await page.request.post(`/api/documents/${databaseId}/views`, {
    headers,
    data: { type: 'BOARD', name: 'Board' },
  });
  expect(view.ok(), await view.text()).toBe(true);
  const { id: viewId } = (await view.json()) as { id: string };
  const grouped = await page.request.patch(`/api/documents/${databaseId}/views/${viewId}`, {
    headers,
    data: { groupByPropertyId: propertyId },
  });
  expect(grouped.ok(), await grouped.text()).toBe(true);

  const row = await page.request.post(`/api/documents/${databaseId}/rows`, {
    headers,
    data: { title: 'Karte auf der Startseite', values: [{ propertyId, value: 'Offen' }] },
  });
  expect(row.ok(), await row.text()).toBe(true);
  const { document } = (await row.json()) as { document: { id: string } };
  return { workspaceId, databaseId, viewId, propertyId, rowId: document.id };
}

async function pinnedBoxId(page: Page, board: Board): Promise<string | null> {
  const response = await page.request.get(`/api/workspaces/${board.workspaceId}/overview/layout`);
  expect(response.ok()).toBe(true);
  const layout = (await response.json()) as {
    pins: { id: string; target: { kind: string; viewId?: string } }[];
  };
  return layout.pins.find((pin) => pin.target.viewId === board.viewId)?.id ?? null;
}

async function statusOf(page: Page, board: Board, origin: string): Promise<string | null> {
  const response = await page.request.post(`/api/documents/${board.databaseId}/rows/query`, {
    headers: { origin },
    data: { limit: 10 },
  });
  expect(response.ok()).toBe(true);
  const { rows } = (await response.json()) as {
    rows: {
      document: { id: string };
      values: { propertyId: string; value: unknown }[];
    }[];
  };
  const row = rows.find((entry) => entry.document.id === board.rowId);
  const value = row?.values.find((entry) => entry.propertyId === board.propertyId)?.value;
  return typeof value === 'string' ? value : null;
}

test('pins a board to the start page and moves a card there', async ({ page, baseURL }) => {
  const origin = baseURL as string;
  const board = await boardWithCard(page, origin);
  try {
    // Pinned from the view's own menu.
    await page.goto(`/arbeitsbereich/${board.workspaceId}/seite/${board.databaseId}`);
    await page.getByTestId(`view-tab-${board.viewId}`).click();
    await page.getByTestId('view-actions').click();
    await page.getByTestId('view-pin-overview').click();
    await expect.poll(() => pinnedBoxId(page, board), { timeout: 15_000 }).not.toBeNull();
    const pinId = (await pinnedBoxId(page, board)) as string;

    // The menu now offers to take it off again.
    await page.getByTestId('view-actions').click();
    await expect(page.getByTestId('view-pin-overview')).toHaveText(/Von Startseite lösen/);
    await page.keyboard.press('Escape');

    // On the start page: the board itself, with the card in "Offen".
    await page.goto(`/arbeitsbereich/${board.workspaceId}`);
    const box = page.getByTestId(`overview-pin-${pinId}`);
    await box.scrollIntoViewIfNeeded();
    await expect(box).toContainText('Board', { timeout: 30_000 });
    await expect(box.getByRole('link', { name: 'Karte auf der Startseite' })).toBeVisible({
      timeout: 30_000,
    });
    const before = await statusOf(page, board, origin);
    expect(before).not.toBeNull();

    // Moving the card, from the card's menu, on the start page.
    await box.getByRole('button', { name: 'Aktionen für diese Karte' }).click();
    await page.getByRole('menuitem', { name: 'Verschieben nach „Erledigt“' }).click();
    await expect.poll(() => statusOf(page, board, origin), { timeout: 15_000 }).not.toBe(before);

    // And back by dragging it, as in the database itself (issue #433).
    const link = await box.getByRole('link', { name: 'Karte auf der Startseite' }).boundingBox();
    const target = await box.locator('[data-board-column]').first().boundingBox();
    if (link === null || target === null) throw new Error('the board is not on the screen');
    await page.mouse.move(link.x + 20, link.y + 8);
    await page.mouse.down();
    await page.mouse.move(target.x + 80, target.y + 60, { steps: 10 });
    await expect(page.getByTestId('board-card-ghost')).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => statusOf(page, board, origin)).toBe(before);

    // The row opens beside the start page, not as a page of its own.
    await box.getByRole('link', { name: 'Karte auf der Startseite' }).click();
    await expect(page.getByTestId('row-peek')).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(`/arbeitsbereich/${board.workspaceId}\\?`));
    await page.getByTestId('row-peek-close').click();
    await expect(page.getByTestId('row-peek')).toHaveCount(0);

    // Taken off from the arranging mode.
    await page.getByTestId('overview-arrange').click();
    await page.getByTestId(`overview-block-pin:${pinId}-remove`).click();
    await expect.poll(() => pinnedBoxId(page, board), { timeout: 15_000 }).toBeNull();
    await page.getByTestId('overview-arrange-done').click();
  } finally {
    const pinId = await pinnedBoxId(page, board);
    if (pinId !== null) {
      await page.request.delete(`/api/workspaces/${board.workspaceId}/overview/pins/${pinId}`, {
        headers: { origin },
      });
    }
    await page.request.post(`/api/documents/${board.databaseId}/archive`, {
      headers: { origin },
    });
    await page.request.delete(`/api/documents/${board.databaseId}`, { headers: { origin } });
  }
});
