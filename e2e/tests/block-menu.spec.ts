import { expect, type Locator, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials, waitForCollaboration } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #229: the handle's menu acts on the block the handle stands beside.
 *
 * "Umwandeln in" changed the block holding the caret instead, and a colour did
 * nothing visible at all, because both worked on the selection and opening the
 * menu does not move it. Which selection stands for a block is unit-tested in
 * `packages/editor/src/block-target.test.ts`; what only a browser proves is
 * that the menu, the caret and `Strg+Z` agree on it.
 */
test.describe('the block menu', () => {
  async function pageWith(page: Page, markdown: string): Promise<void> {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Blockmenü ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: `${markdown}\n`, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    await waitForCollaboration(page);
  }

  const textBlock = (page: Page, text: string): Locator =>
    page.locator('.exocortex-editor :is(p, h2)', { hasText: new RegExp(`^${text}$`) });

  /** Points at a block and opens the menu of the handle beside it. */
  async function openMenuOf(page: Page, block: Locator): Promise<void> {
    const box = await block.boundingBox();
    if (box === null) throw new Error('block has no layout');
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 6 });
    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();
    await expect
      .poll(async () => {
        const at = await handle.boundingBox();
        return at === null ? Number.POSITIVE_INFINITY : Math.abs(at.y - box.y);
      })
      .toBeLessThan(6);
    await handle.click();
    await expect(page.getByTestId('block-duplicate')).toBeVisible();
  }

  /**
   * Points at the start of a block's text and travels to its handle the way a
   * hand does, frame by frame, checking at every step that the handle stays
   * beside that block; then presses and releases it (issue #286).
   */
  async function travelToHandleOf(page: Page, block: Locator): Promise<void> {
    const box = await block.boundingBox();
    if (box === null) throw new Error('block has no layout');
    const handle = page.getByTestId('block-handle');
    const handleOffset = async (): Promise<number> => {
      const at = await handle.boundingBox();
      return at === null ? Number.POSITIVE_INFINITY : Math.abs(at.y - box.y);
    };
    // Coming from the right, onto the first letters: the zone where the
    // handle used to go to the block around this one straight away.
    await page.mouse.move(box.x + 120, box.y + box.height / 2);
    await page.mouse.move(box.x + 6, box.y + box.height / 2, { steps: 6 });
    await expect(handle).toBeVisible();
    await expect.poll(handleOffset).toBeLessThan(6);
    const at = await handle.boundingBox();
    if (at === null) throw new Error('handle has no layout');
    const from = { x: box.x + 6, y: box.y + box.height / 2 };
    const to = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    const steps = 16;
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * step) / steps,
        from.y + ((to.y - from.y) * step) / steps,
      );
      // Two frames: the plugin decides once per animation frame.
      await page.evaluate(() => {
        const frames = globalThis as unknown as {
          requestAnimationFrame: (callback: () => void) => number;
        };
        return new Promise<void>((resolve) => {
          frames.requestAnimationFrame(() => frames.requestAnimationFrame(resolve));
        });
      });
      expect(await handleOffset(), `step ${step} of ${steps}`).toBeLessThan(6);
    }
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId('block-duplicate')).toBeVisible();
  }

  async function caretAtEndOf(page: Page, block: Locator): Promise<void> {
    await block.click();
    await page.keyboard.press('End');
  }

  test('turns the block beside the handle, not the one holding the caret', async ({ page }) => {
    await pageWith(page, ['Alpha', 'Beta', 'Gamma'].join('\n\n'));
    await expect(textBlock(page, 'Gamma')).toBeVisible({ timeout: 30_000 });

    await caretAtEndOf(page, textBlock(page, 'Alpha'));
    await openMenuOf(page, textBlock(page, 'Gamma'));
    await page.getByTestId('block-turn-into').click();
    await page.getByTestId('turn-into-heading-2').click();

    await expect(page.locator('.exocortex-editor h2')).toHaveCount(1);
    await expect(page.locator('.exocortex-editor h2')).toContainText('Gamma');
    await expect(page.locator('.exocortex-editor p', { hasText: 'Alpha' })).toHaveCount(1);
    // The caret went with the action: typing continues the changed block, and
    // no text selection is left behind to raise the formatting toolbar.
    await expect(page.getByTestId('selection-toolbar')).toBeHidden();
    await page.keyboard.type('!');
    await expect(page.locator('.exocortex-editor h2')).toContainText('Gamma!');

    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(page.locator('.exocortex-editor h2')).toHaveCount(0);
    await expect(textBlock(page, 'Gamma')).toHaveCount(1);
  });

  /**
   * Issue #289: a click on the handle marks its block, the way a frame in the
   * margin does (#270), and the delete key acts on that block whether the menu
   * is still open or was closed with `Escape`.
   */
  test('marks the block on a handle click, and Entf deletes it with the menu open', async ({
    page,
  }) => {
    await pageWith(page, ['Alpha', 'Beta', 'Gamma'].join('\n\n'));
    await expect(textBlock(page, 'Gamma')).toBeVisible({ timeout: 30_000 });

    await caretAtEndOf(page, textBlock(page, 'Alpha'));
    await openMenuOf(page, textBlock(page, 'Beta'));
    await expect(textBlock(page, 'Beta')).toHaveClass(/ProseMirror-selectednoderange/);
    await expect(textBlock(page, 'Alpha')).not.toHaveClass(/ProseMirror-selectednoderange/);

    await page.keyboard.press('Delete');
    await expect(page.getByTestId('block-duplicate')).toBeHidden();
    await expect(textBlock(page, 'Beta')).toHaveCount(0);
    await expect(textBlock(page, 'Alpha')).toHaveCount(1);
    await expect(textBlock(page, 'Gamma')).toHaveCount(1);

    await page.keyboard.press('Control+z');
    await expect(textBlock(page, 'Beta')).toHaveCount(1);
  });

  test('keeps the mark after Escape, and the next Entf deletes the block', async ({ page }) => {
    await pageWith(page, ['Alpha', 'Beta', 'Gamma'].join('\n\n'));
    await expect(textBlock(page, 'Gamma')).toBeVisible({ timeout: 30_000 });

    await openMenuOf(page, textBlock(page, 'Gamma'));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('block-duplicate')).toBeHidden();
    await expect(textBlock(page, 'Gamma')).toHaveClass(/ProseMirror-selectednoderange/);

    await page.keyboard.press('Backspace');
    await expect(textBlock(page, 'Gamma')).toHaveCount(0);
    await expect(textBlock(page, 'Beta')).toHaveCount(1);

    await page.keyboard.press('Control+z');
    await expect(textBlock(page, 'Gamma')).toHaveCount(1);
  });

  /**
   * Issue #365: a long block goes without a question, too. The dialog of #91
   * stood over the whole page for a text above 280 characters; now `Entf`
   * deletes the marked block at once, and `Strg+Z` restores it whole, with
   * the same block id.
   */
  test('deletes a long paragraph at once with Entf, and Strg+Z restores it whole', async ({
    page,
  }) => {
    const long = `Langer Absatz ${'mit viel Text '.repeat(30).trim()}`;
    await pageWith(page, ['Alpha', long, 'Gamma'].join('\n\n'));
    const paragraph = page.locator('.exocortex-editor p', { hasText: 'Langer Absatz' });
    await expect(paragraph).toBeVisible({ timeout: 30_000 });
    const blockId = await paragraph.getAttribute('data-block-id');
    expect(blockId).not.toBeNull();

    await openMenuOf(page, paragraph);
    await page.keyboard.press('Delete');
    await expect(paragraph).toHaveCount(0);
    await expect(page.getByTestId('destructive-confirm')).toHaveCount(0);
    await expect(textBlock(page, 'Alpha')).toHaveCount(1);
    await expect(textBlock(page, 'Gamma')).toHaveCount(1);

    await page.keyboard.press('Control+z');
    await expect(paragraph).toHaveCount(1);
    await expect(paragraph).toHaveText(long);
    await expect(paragraph).toHaveAttribute('data-block-id', blockId ?? '');
  });

  test('marks a block without text, a divider, in the same field', async ({ page }) => {
    await pageWith(page, ['Alpha', '---', 'Gamma'].join('\n\n'));
    const divider = page.locator('.exocortex-editor hr');
    await expect(divider).toBeVisible({ timeout: 30_000 });

    const box = await divider.boundingBox();
    if (box === null) throw new Error('divider has no layout');
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 6 });
    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();
    await handle.click();
    await expect(page.getByTestId('block-duplicate')).toBeVisible();

    await expect(divider).toHaveClass(/ProseMirror-selectednode/);
    const field = await divider.evaluate((element) => {
      // The e2e project has no DOM library: the browser's globals are typed here.
      const browser = globalThis as unknown as {
        getComputedStyle: (target: unknown) => { boxShadow: string };
      };
      return browser.getComputedStyle(element).boxShadow;
    });
    expect(field).not.toBe('none');

    await page.keyboard.press('Delete');
    await expect(divider).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(divider).toHaveCount(1);
  });

  test('colours the whole block beside the handle', async ({ page }) => {
    await pageWith(page, ['Alpha', 'Beta zwei Wörter'].join('\n\n'));
    await expect(textBlock(page, 'Beta zwei Wörter')).toBeVisible({ timeout: 30_000 });

    await caretAtEndOf(page, textBlock(page, 'Alpha'));
    await openMenuOf(page, textBlock(page, 'Beta zwei Wörter'));
    await page.getByTestId('block-color').click();
    await page.getByTestId('text-color-red').click();

    const red = page.locator('.exocortex-editor [data-text-color="red"]');
    await expect(red).toHaveCount(1);
    await expect(red).toHaveText('Beta zwei Wörter');
    await expect(page.getByTestId('selection-toolbar')).toBeHidden();

    await page.keyboard.press('Control+z');
    await expect(red).toHaveCount(0);
    await expect(textBlock(page, 'Beta zwei Wörter')).toHaveCount(1);
  });

  test('reaches a list item, a nested item and a quote', async ({ page }) => {
    await pageWith(
      page,
      ['Oben', '- Eins\n- Zwei\n  - Unter', '> Zitat eins\n>\n> Zitat zwei'].join('\n\n'),
    );
    await expect(textBlock(page, 'Unter')).toBeVisible({ timeout: 30_000 });
    await caretAtEndOf(page, textBlock(page, 'Oben'));

    // A nested item: only its own text turns green.
    await openMenuOf(page, textBlock(page, 'Unter'));
    await page.getByTestId('block-color').click();
    await page.getByTestId('text-color-green').click();
    await expect(page.locator('.exocortex-editor [data-text-color="green"]')).toHaveText('Unter');

    // An item of the outer list: the list it belongs to becomes numbered, the
    // sub-list keeps its points.
    await openMenuOf(page, textBlock(page, 'Zwei'));
    await page.getByTestId('block-turn-into').click();
    await page.getByTestId('turn-into-ordered-list').click();
    await expect(page.locator('.exocortex-editor ol > li > p', { hasText: 'Zwei' })).toHaveCount(1);
    await expect(page.locator('.exocortex-editor ol ul > li > p')).toHaveText('Unter');

    // A paragraph in a quote: the caret stayed in "Oben" throughout.
    await openMenuOf(page, textBlock(page, 'Zitat zwei'));
    await page.getByTestId('block-color').click();
    await page.getByTestId('text-background-yellow').click();
    await expect(
      page.locator('.exocortex-editor blockquote [data-text-background="yellow"]'),
    ).toHaveText('Zitat zwei');
    await expect(
      textBlock(page, 'Oben').locator('[data-text-color], [data-text-background]'),
    ).toHaveCount(0);
  });

  test('keeps the handle on a nested item while the pointer travels to it', async ({ page }) => {
    await pageWith(
      page,
      [
        'Oben',
        '- Eins\n  - Zwei\n    - Drei',
        '1. Alpha\n   1. Beta\n      1. Gamma',
        '- [ ] Aufgabe\n  - [ ] Teilaufgabe',
        '> Zitat eins\n>\n> Zitat zwei',
      ].join('\n\n'),
    );
    await expect(textBlock(page, 'Teilaufgabe')).toBeVisible({ timeout: 30_000 });

    for (const text of ['Zwei', 'Drei', 'Gamma', 'Teilaufgabe', 'Zitat zwei']) {
      await travelToHandleOf(page, textBlock(page, text));
      await page.getByTestId('block-color').click();
      await page.getByTestId('text-color-green').click();
      await expect(page.getByTestId('block-duplicate')).toBeHidden();
    }

    // The menu each time belonged to the item the pointer came from, never to
    // the item or the quote around it.
    await expect(page.locator('.exocortex-editor [data-text-color="green"]')).toHaveText([
      'Zwei',
      'Drei',
      'Gamma',
      'Teilaufgabe',
      'Zitat zwei',
    ]);
  });
  /**
   * Issue #284: "Absatz" on a list item makes it an ordinary line, splitting
   * the list around it and keeping its sub-items as a list underneath; the
   * other conversions take it out of its list the same way. Which blocks
   * come out is unit-tested beside `turnBlockInto`; this proves the real
   * menu, the caret and the collaborative undo agree.
   */
  test('turns a list item into a line, a heading or a quote', async ({ page }) => {
    await pageWith(
      page,
      [
        'Oben',
        '- Eins\n- Zwei\n  - Unter\n- Drei\n- Vier',
        '1. Alpha\n2. Beta\n3. Gamma',
        '- [ ] Aufgabe eins\n- [x] Aufgabe zwei\n- [ ] Aufgabe drei',
      ].join('\n\n'),
    );
    await expect(textBlock(page, 'Aufgabe drei')).toBeVisible({ timeout: 30_000 });
    await caretAtEndOf(page, textBlock(page, 'Oben'));

    const topLevel = (text: string): Locator =>
      page.locator('.exocortex-editor .ProseMirror > p', {
        hasText: new RegExp(`^${text}$`),
      });
    const listItem = (text: string): Locator =>
      page.locator('.exocortex-editor li p', { hasText: new RegExp(`^${text}$`) });
    // The task list is a `ul` too.
    const bulletLists = page.locator(
      '.exocortex-editor .ProseMirror > ul:not([data-type="taskList"])',
    );
    async function turnInto(text: string, entry: string): Promise<void> {
      await openMenuOf(page, textBlock(page, text));
      await page.getByTestId('block-turn-into').click();
      await page.getByTestId(`turn-into-${entry}`).click();
      await expect(page.getByTestId('block-duplicate')).toBeHidden();
    }

    // In the middle, with a sub-item: the list splits around it, the sub-item
    // stays a list underneath, and one undo puts all of it back.
    await turnInto('Zwei', 'paragraph');
    await expect(topLevel('Zwei')).toHaveCount(1);
    await expect(listItem('Zwei')).toHaveCount(0);
    await expect(bulletLists).toHaveCount(3);
    await expect(listItem('Unter')).toHaveCount(1);
    await expect(page.getByTestId('selection-toolbar')).toBeHidden();
    await page.keyboard.press('Control+z');
    await expect(listItem('Zwei')).toHaveCount(1);
    await expect(bulletLists).toHaveCount(1);

    // The first and the last item; the caret ends after the line's text.
    await turnInto('Eins', 'paragraph');
    await expect(topLevel('Eins')).toHaveCount(1);
    await page.keyboard.type('!');
    await expect(topLevel('Eins!')).toHaveCount(1);
    await turnInto('Vier', 'paragraph');
    await expect(topLevel('Vier')).toHaveCount(1);
    await expect(listItem('Drei')).toHaveCount(1);

    // A numbered list and a task list split the same way.
    await turnInto('Beta', 'paragraph');
    await expect(topLevel('Beta')).toHaveCount(1);
    await expect(page.locator('.exocortex-editor .ProseMirror > ol')).toHaveCount(2);
    await turnInto('Aufgabe zwei', 'paragraph');
    await expect(topLevel('Aufgabe zwei')).toHaveCount(1);
    await expect(listItem('Aufgabe eins')).toHaveCount(1);
    await expect(listItem('Aufgabe drei')).toHaveCount(1);

    // Conversions that did nothing on a list item before, or hit its sub-item.
    await turnInto('Zwei', 'heading-2');
    // A heading carries its fold toggle beside the text, so no exact match.
    await expect(page.locator('.exocortex-editor h2', { hasText: 'Zwei' })).toHaveCount(1);
    await expect(page.locator('.exocortex-editor li h2')).toHaveCount(0);
    await expect(listItem('Unter')).toHaveCount(1);
    await turnInto('Drei', 'blockquote');
    await expect(
      page.locator('.exocortex-editor .ProseMirror > blockquote p', { hasText: /^Drei$/ }),
    ).toHaveCount(1);
    await expect(listItem('Drei')).toHaveCount(0);
  });

  /**
   * Issue #253: a ticked task steps back, and a list is sorted once from the
   * handle's menu. The order and the undo are unit-tested in
   * `packages/editor/src/list-sort.test.ts`; the browser proves the colour the
   * stylesheet really gives, the menu entry and `Strg+Z` through Yjs.
   */
  test('mutes a done task and sorts a list from the handle', async ({ page }) => {
    await pageWith(
      page,
      [
        'Oben',
        '- [x] Erledigt\n  - [ ] Noch offen\n- [ ] Offen eins\n- [x] Auch erledigt\n- [ ] Offen zwei',
        // Without a line between them, Markdown reads the two as one list.
        'Zahlen',
        '- Zehn 10\n- Neun 9\n- Elf 11',
      ].join('\n\n'),
    );
    await expect(textBlock(page, 'Offen zwei')).toBeVisible({ timeout: 30_000 });

    const listItem = (text: string): Locator =>
      page.locator('.exocortex-editor li p', { hasText: new RegExp(`^${text}$`) });
    const ink = (text: string) =>
      listItem(text).evaluate((element) => {
        // The e2e project has no DOM library: the browser's globals are typed here.
        const browser = globalThis as unknown as {
          getComputedStyle: (target: unknown) => { color: string; textDecorationLine: string };
        };
        const style = browser.getComputedStyle(element);
        return { color: style.color, line: style.textDecorationLine };
      });
    const done = await ink('Erledigt');
    const open = await ink('Offen eins');
    const openUnderDone = await ink('Noch offen');
    expect(done.line).toContain('line-through');
    expect(open.line).not.toContain('line-through');
    expect(done.color).not.toBe(open.color);
    // An open sub-task under a done one is still work: full ink, no strike.
    expect(openUnderDone.color).toBe(open.color);
    expect(openUnderDone.line).not.toContain('line-through');

    const order = (): Promise<string[]> =>
      page
        .locator('.exocortex-editor .ProseMirror > ul[data-type="taskList"] > li > div > p')
        .allTextContents();
    await caretAtEndOf(page, textBlock(page, 'Oben'));
    await openMenuOf(page, textBlock(page, 'Offen eins'));
    await page.getByTestId('block-sort').click();
    await page.getByTestId('block-sort-checked').click();
    await expect.poll(order).toEqual(['Offen eins', 'Offen zwei', 'Erledigt', 'Auch erledigt']);
    // The sub-task went with its parent.
    await expect(
      page.locator('.exocortex-editor li[data-checked="true"] li p', { hasText: 'Noch offen' }),
    ).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect.poll(order).toEqual(['Erledigt', 'Offen eins', 'Auch erledigt', 'Offen zwei']);

    // A plain list has no "done" order, and sorts by its numbers.
    const bullets = (): Promise<string[]> =>
      page
        .locator('.exocortex-editor .ProseMirror > ul:not([data-type="taskList"]) > li > p')
        .allTextContents();
    await openMenuOf(page, textBlock(page, 'Neun 9'));
    await page.getByTestId('block-sort').click();
    await expect(page.getByTestId('block-sort-checked')).toHaveCount(0);
    await page.getByTestId('block-sort-numeric').click();
    await expect.poll(bullets).toEqual(['Neun 9', 'Zehn 10', 'Elf 11']);

    // Issue #366: every key also sorts the other way round; text and date are
    // proven in the unit test, the browser proves the entries are there.
    await openMenuOf(page, textBlock(page, 'Neun 9'));
    await page.getByTestId('block-sort').click();
    for (const order of ['alphabeticalDesc', 'dateDesc', 'date']) {
      await expect(page.getByTestId(`block-sort-${order}`)).toBeVisible();
    }
    await page.getByTestId('block-sort-numericDesc').click();
    await expect.poll(bullets).toEqual(['Elf 11', 'Zehn 10', 'Neun 9']);
  });
});
