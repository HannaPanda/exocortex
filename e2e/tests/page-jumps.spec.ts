import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #292: to the end of a long page and back.
 *
 * A page clearly longer than the screen gets "Zum Seitenende" at the bottom
 * right, and once the reader is far enough down "Zum Seitenanfang" as well; a
 * short page gets neither. The jump to the end puts the caret behind the last
 * character and adds no block (#257); on a phone it only scrolls, and the
 * buttons stand above the outline's button. The palette offers both. The
 * thresholds are unit-tested in `page-jumps-geometry.test.ts`.
 */

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ page, baseURL }) => {
  for (const id of created.splice(0)) {
    await page.request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

/** What the page's editor instance answers about its state. */
interface EditorHandle {
  editor: {
    isFocused: boolean;
    state: {
      selection: { from: number; to: number; empty: boolean };
      doc: { childCount: number; content: { size: number }; lastChild: { nodeSize: number } };
    };
  };
}

interface Scroll {
  top: number;
  bottomGap: number;
}

function markdown(sections: number): string {
  const parts: string[] = [];
  for (let index = 1; index <= sections; index += 1) {
    parts.push(`## Abschnitt ${String(index)}`);
    parts.push(`Absatz ${String(index)}: ein Satz, der über eine Zeile hinausreichen darf.`);
  }
  return `${parts.join('\n\n')}\n`;
}

async function openPage(page: Page, sections: number): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Seitenende ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  created.push(id);
  const write = await page.request.post(`/api/documents/${id}/content`, {
    data: { markdown: markdown(sections), mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(
    page.locator('.exocortex-editor p', { hasText: `Absatz ${String(sections)}:` }),
  ).toBeVisible({ timeout: 30_000 });
}

function scroll(page: Page): Promise<Scroll> {
  return page.locator('.exocortex-page-scroll').evaluate((element) => {
    const scroller = element as unknown as {
      scrollTop: number;
      scrollHeight: number;
      clientHeight: number;
    };
    return {
      top: scroller.scrollTop,
      bottomGap: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
    };
  });
}

async function editorState(page: Page): Promise<{
  focused: boolean;
  blocks: number;
  atEnd: boolean;
}> {
  return page.locator('.ProseMirror.exocortex-editor-canvas').evaluate((element) => {
    const { editor } = element as unknown as EditorHandle;
    const { selection, doc } = editor.state;
    // The end of the last paragraph: the document's size minus its closing token.
    return {
      focused: editor.isFocused,
      blocks: doc.childCount,
      atEnd: selection.empty && selection.from === doc.content.size - 1,
    };
  });
}

test.describe('page jumps', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a long page jumps to its end, caret behind the last character, and back', async ({
    page,
  }) => {
    await openPage(page, 40);
    const before = await editorState(page);

    await expect(page.getByTestId('page-jump-end')).toBeVisible();
    await expect(page.getByTestId('page-jump-start')).toHaveCount(0);

    await page.getByTestId('page-jump-end').click();
    await expect.poll(async () => (await scroll(page)).bottomGap, { timeout: 10_000 }).toBe(0);
    const after = await editorState(page);
    expect(after.focused).toBe(true);
    expect(after.atEnd).toBe(true);
    // A jump is a selection, never a new paragraph (#257).
    expect(after.blocks).toBe(before.blocks);

    await expect(page.getByTestId('page-jump-end')).toHaveCount(0);
    await page.getByTestId('page-jump-start').click();
    await expect.poll(async () => (await scroll(page)).top, { timeout: 10_000 }).toBe(0);
    await expect(page.getByTestId('page-jump-start')).toHaveCount(0);
    expect((await editorState(page)).blocks).toBe(before.blocks);
  });

  test('a page shorter than three screens has no jump buttons and no command', async ({ page }) => {
    await openPage(page, 3);
    await expect(page.getByTestId('page-jumps')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Zum Seitenende springen');
    // The words still offer a search in the big search and in old chats
    // (#298); only the command itself must be missing.
    await expect(page.getByRole('option', { name: /^Zum Seitenende springen/ })).toHaveCount(0);
  });

  test('the palette jumps to the end and back to the start', async ({ page }) => {
    await openPage(page, 40);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Zum Seitenende springen');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await scroll(page)).bottomGap, { timeout: 10_000 }).toBe(0);
    expect((await editorState(page)).atEnd).toBe(true);

    await page.keyboard.press('Control+k');
    await page.keyboard.type('Zum Seitenanfang springen');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await scroll(page)).top, { timeout: 10_000 }).toBe(0);
  });
});

test.describe('page jumps on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('stand above the outline button and only scroll', async ({ page }) => {
    await openPage(page, 40);
    const jump = page.getByTestId('page-jump-end');
    const outline = page.getByTestId('page-outline-compact');
    await expect(jump).toBeVisible();
    await expect(outline).toBeVisible();
    const jumpBox = await jump.boundingBox();
    const outlineBox = await outline.boundingBox();
    if (jumpBox === null || outlineBox === null) throw new Error('not laid out');
    expect(jumpBox.y + jumpBox.height).toBeLessThanOrEqual(outlineBox.y);
    // A finger's size, like the outline's button.
    expect(jumpBox.height).toBeGreaterThanOrEqual(44);

    const before = await editorState(page);
    await jump.tap();
    await expect.poll(async () => (await scroll(page)).bottomGap, { timeout: 10_000 }).toBe(0);
    const after = await editorState(page);
    // No caret, so no keyboard over the end the reader wanted to see.
    expect(after.focused).toBe(false);
    expect(after.blocks).toBe(before.blocks);
    await expect(page.getByTestId('page-jump-start')).toBeVisible();
  });
});
