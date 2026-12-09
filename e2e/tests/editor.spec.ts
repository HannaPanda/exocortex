import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  createPage,
  presetPanelPreference,
  requireSeedCredentials,
  waitForCollaboration,
} from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/** The slice of the DOM library the clipboard checks use; the e2e project
 *  compiles without it, the browser has it. */
interface ClipboardBrowser {
  DataTransfer: new () => {
    setData: (type: string, value: string) => void;
    getData: (type: string) => string;
  };
  ClipboardEvent: new (type: string, init: Record<string, unknown>) => unknown;
}

// Reuse the session created by the global setup instead of logging in again:
// sign-in is rate limited by design.
test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** What `Locator.boundingBox` answers with when the element has a layout. */
type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

/**
 * The editor's *reachability*, not its schema.
 *
 * The Markdown and schema layers are covered by unit tests in
 * `packages/editor`. What only a browser can prove is that the formatting exists
 * where a user can find it: a toolbar over a selection, a `/` menu, a block handle.
 * That is precisely what was missing before this suite existed.
 */
test.describe('editor', () => {
  /** Opens a fresh page and puts the caret in the editor. */
  async function openEditor(page: Page): Promise<void> {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Editor ${Date.now().toString(36)}`);
    await expect(page.getByTestId('editor-surface')).toBeVisible();
    await page.getByTestId('editor-surface').click();
  }

  test('formats a selection through the toolbar', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('Formatierung funktioniert');
    // Select the whole paragraph.
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');

    const toolbar = page.getByTestId('selection-toolbar');
    await expect(toolbar).toBeVisible();

    await page.getByTestId('mark-bold').click();
    await expect(page.locator('.exocortex-editor strong')).toHaveText('Formatierung funktioniert');

    // Re-select: applying a mark leaves the selection in place, but the assertion
    // above waited for a DOM change, and the toolbar has repositioned since.
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.getByTestId('mark-underline').click();
    await expect(page.locator('.exocortex-editor u')).toHaveCount(1);

    // The buttons report the state of the selection.
    await expect(page.getByTestId('mark-bold')).toHaveAttribute('data-pressed', '');
  });

  /**
   * The formatting bar is one Tab stop, not fourteen.
   *
   * This is what `role="toolbar"` promises a screen reader and a keyboard user,
   * and for a long time this bar could not keep the promise: Base UI 1.0.0-rc.0
   * swallowed the click of a `Toolbar.Button` that rendered our own `Button`, so
   * every control was a plain button outside the roving tabindex
   * (`docs/deviations.md` 15). The workaround is gone since 1.8.0, and this test
   * is what stops it coming back unnoticed: a roving tabindex means exactly one
   * control is reachable by Tab and the arrow keys move between them.
   */
  test('the selection toolbar is a single tab stop with arrow-key navigation', async ({ page }) => {
    await openEditor(page);

    // Deliberately late: the bar lives in a detached div until the first
    // selection appends it, and the roving tabindex has to survive any gap
    // between the two. A version of this waited a fixed number of frames and
    // gave up, which made the case pass on its own and fail in a full run
    // (issue #89) -- the slower the machine, the longer this pause has to be
    // for the test to mean anything.
    await page.waitForTimeout(2000);

    await page.keyboard.type('Tastaturbedienung');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');

    const toolbar = page.getByTestId('selection-toolbar');
    await expect(toolbar).toBeVisible();

    await expect(toolbar.locator('button[tabindex="0"]')).toHaveCount(1);
    expect(await toolbar.locator('button[tabindex="-1"]').count()).toBeGreaterThan(1);

    // Arrow keys move the roving focus; Tab would leave the bar altogether.
    await page.getByTestId('mark-bold').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('mark-italic')).toBeFocused();
  });

  test('applies a text colour from the toolbar', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Farbiger Text');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');

    await page.getByTestId('color-trigger').click();
    await page.getByTestId('text-color-red').click();

    // The document stores the colour *name*, never a CSS value.
    await expect(page.locator('.exocortex-editor [data-text-color="red"]')).toHaveText(
      'Farbiger Text',
    );
  });

  /**
   * The selection toolbar's functions at the caret, with nothing marked
   * (issue #382): they are in the slash menu, under "Im Text".
   */
  test('switches a mark on at the caret through the slash menu', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Davor ');
    await page.keyboard.type('/fett');
    await expect(page.getByTestId('slash-option-inline-bold')).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.type('stark');

    await expect(page.locator('.exocortex-editor strong')).toHaveText('stark');
    await expect(page.locator('.exocortex-editor p').first()).toHaveText('Davor stark');
    // Nothing was marked, so the toolbar has nothing to stand over.
    await expect(page.getByTestId('selection-toolbar')).toBeHidden();
  });

  test('colours what follows through the slash menu', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('/farbe');
    await page.keyboard.press('Enter');

    const menu = page.getByTestId('caret-color-menu');
    await expect(menu).toBeVisible();
    await menu.getByTestId('text-color-red').click();
    await page.keyboard.type('rot');

    await expect(page.locator('.exocortex-editor [data-text-color="red"]')).toHaveText('rot');
  });

  test('chooses a colour at the caret without the mouse', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('/farbe');
    await page.keyboard.press('Enter');

    const menu = page.getByTestId('caret-color-menu');
    await expect(menu).toBeVisible();
    // Standard, Grau, Braun: the third item down is a colour that shows.
    for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowDown');
    await expect(menu.getByTestId('text-color-brown')).toHaveAttribute('data-highlighted', '');
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();

    // The focus is back in the text, and what is typed now is brown.
    await page.keyboard.type('braun');
    await expect(page.locator('.exocortex-editor [data-text-color="brown"]')).toHaveText('braun');
  });

  test('inserts a link and an emoji at the caret through the slash menu', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Siehe ');
    await page.keyboard.type('/link');
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('caret-link-menu')).toBeVisible();
    await expect(page.getByTestId('link-input')).toBeFocused();
    await page.keyboard.type('example.com');
    await page.keyboard.press('Enter');

    // The link brings its own words, and what follows is plain text again.
    const link = page.locator('.exocortex-editor a[href="https://example.com"]');
    await expect(link).toHaveText('example.com');
    await page.keyboard.type(' danach ');
    await expect(link).toHaveText('example.com');

    await page.keyboard.type('/emoji');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('caret-emoji-menu')).toBeVisible();
    await expect(page.getByTestId('emoji-search')).toBeFocused();
    await page.keyboard.type('rakete');
    await page.getByTestId('emoji-🚀').click();

    await expect(page.locator('.exocortex-editor p').first()).toHaveText(
      'Siehe example.com danach 🚀',
    );
    // Escape-free close: the caret is back in the text, behind the emoji.
    await page.keyboard.type('!');
    await expect(page.locator('.exocortex-editor p').first()).toHaveText(
      'Siehe example.com danach 🚀!',
    );
  });

  test('inserts a block through the slash menu', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/');
    await expect(page.getByTestId('slash-menu')).toBeVisible();

    // Typing narrows the list; Enter takes the highlighted entry.
    await page.keyboard.type('aufgabe');
    await expect(page.getByTestId('slash-option-task-list')).toBeVisible();
    await page.keyboard.press('Enter');

    await expect(page.locator('.exocortex-editor ul[data-type="taskList"]')).toHaveCount(1);
    await page.keyboard.type('Erste Aufgabe');
    await expect(page.getByTestId('editor-surface')).toContainText('Erste Aufgabe');
  });

  /**
   * The slash menu stays on screen at the bottom of a short page (issue #236).
   *
   * A page that fits the window cannot be scrolled, so a menu that opens
   * downwards past the bottom edge leaves options nobody can reach, and a
   * highlight that walks out of the list's own scroll box is just as lost.
   */
  for (const viewport of [
    { name: 'a short window', width: 1280, height: 640 },
    { name: 'a phone', width: 390, height: 640 },
  ]) {
    test(`keeps the slash menu reachable at the bottom of ${viewport.name}`, async ({ page }) => {
      await openEditor(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      // Walk the caret down until it sits close to the bottom edge.
      const surface = page.getByTestId('editor-surface');
      const lastBlock = surface.locator(':scope > *').last();
      for (let line = 0; line < 60; line += 1) {
        const box = await lastBlock.boundingBox();
        if (box !== null && box.y + box.height > viewport.height - 90) break;
        await page.keyboard.press('Enter');
      }

      await page.keyboard.type('/');
      const menu = page.getByTestId('slash-menu');
      await expect(menu).toBeVisible();

      const inside = async (locator: typeof menu): Promise<void> => {
        const box = await locator.boundingBox();
        expect(box).not.toBeNull();
        if (box === null) return;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      };
      await inside(menu);

      // Up from the first option wraps to the last one, which has to scroll into
      // the list's view, and back down to the first one again.
      await page.keyboard.press('ArrowUp');
      const active = menu.locator('[role="option"][aria-selected="true"]');
      await expect(active).toBeInViewport({ ratio: 1 });
      await inside(active);
      await page.keyboard.press('ArrowDown');
      await expect(active).toBeInViewport({ ratio: 1 });
      await inside(active);

      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    });
  }

  test('inserts a toggle through the slash menu', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/umschalt');
    await expect(page.getByTestId('slash-option-toggle')).toBeVisible();
    await page.getByTestId('slash-option-toggle').click();
    // The node view renders `div[data-type="details"]`; native `details` markup is
    // only produced by the HTML export.
    await expect(page.locator('.exocortex-editor [data-type="details"]')).toHaveCount(1);
  });

  test('inserts a table of contents through the slash menu', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/inhaltsver');
    await expect(page.getByTestId('slash-option-table-of-contents')).toBeVisible();
    await page.getByTestId('slash-option-table-of-contents').click();
    await expect(page.locator('.exocortex-editor nav[data-toc]')).toHaveCount(1);
  });

  /**
   * Issue #228: the table of contents follows its headings, jumps to them, and
   * is drawn behind a public link too. Unit-tested in `packages/editor`; what
   * only a browser proves is the redraw on a real page and the two readers.
   */
  test('keeps the table of contents in step with its headings, everywhere', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Verzeichnis ${Date.now().toString(36)}`);
    const filler = Array.from({ length: 30 }, (_, index) => `Absatz ${String(index)}`).join('\n\n');
    const markdown = [
      ':::toc',
      ':::',
      '',
      '## Anfang',
      '',
      filler,
      '',
      '### Tiefer',
      '',
      'Ende',
      '',
    ];
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: markdown.join('\n'), mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();

    const surface = page.getByTestId('editor-surface');
    const entries = surface.locator('nav[data-toc] li');
    await expect(entries).toHaveText(['Anfang', 'Tiefer'], { timeout: 30_000 });
    // Indented by the levels in use: H2 is the top here, H3 one step in.
    await expect(entries.nth(0)).toHaveAttribute('data-depth', '0');
    await expect(entries.nth(1)).toHaveAttribute('data-depth', '1');

    // Renaming a heading further down redraws the list.
    await surface.locator('h3').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' unten');
    await expect(entries).toHaveText(['Anfang', 'Tiefer unten']);

    // An entry jumps to its heading by the heading's block id.
    await page.keyboard.press('Control+Home');
    const link = entries.nth(1).locator('a');
    await expect(link).toHaveAttribute('href', /^#[a-z0-9]{12}$/);
    await link.click();
    await expect(surface.locator('h3')).toBeInViewport();
    // The heading it lands on is lit for a moment (issue #290).
    await expect(page.getByTestId('jump-target')).toHaveCount(1);
    await expect(page.getByTestId('jump-target')).toHaveCount(0, { timeout: 4000 });

    const granted = await page.request.post(`/api/documents/${documentId}/shares`, {
      data: { kind: 'PUBLIC_LINK', scope: 'PAGE_ONLY' },
    });
    expect(granted.status(), await granted.text()).toBe(201);
    const { share } = (await granted.json()) as { share: { id: string; token: string } };
    try {
      const reader = page.locator('article');
      await expect
        .poll(
          async () => {
            await page.goto(`/freigabe/${share.token}`);
            return reader.locator('nav[data-toc] a').allTextContents();
          },
          { timeout: 60_000 },
        )
        .toEqual(['Anfang', 'Tiefer unten']);
      await reader.locator('nav[data-toc] a', { hasText: 'Tiefer unten' }).click();
      await expect(reader.getByText('Tiefer unten', { exact: true }).last()).toBeInViewport();
    } finally {
      await page.request.delete(`/api/shares/${share.id}`);
    }
  });

  test('converts a paragraph into a heading through the toolbar', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Wird eine Überschrift');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');

    await page.getByTestId('turn-into-trigger').click();
    await page.getByTestId('turn-into-heading-2').click();

    // `toContainText`, not `toHaveText`: a heading also carries the collapse
    // button of the collapsible-heading extension.
    await expect(page.locator('.exocortex-editor h2')).toContainText('Wird eine Überschrift');
  });

  test('duplicates and deletes a block through the block actions', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Ein Block');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');

    await page.getByTestId('block-actions-trigger').click();
    await page.getByTestId('block-duplicate').click();
    await expect(page.locator('.exocortex-editor p', { hasText: 'Ein Block' })).toHaveCount(2);

    // Duplicating moves the cursor into the copy and collapses the selection, so
    // the toolbar is gone; select again to reopen it.
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await expect(page.getByTestId('block-actions-trigger')).toBeVisible();
    await page.getByTestId('block-actions-trigger').click();
    await page.getByTestId('block-delete').click();
    await expect(page.locator('.exocortex-editor p', { hasText: 'Ein Block' })).toHaveCount(1);

    // A block that holds other blocks goes without a question too (issue
    // #365, which took back the dialog of #91), and Strg+Z brings it back.
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('> Ein Zitat');
    await expect(page.locator('.exocortex-editor blockquote')).toHaveCount(1);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.getByTestId('block-actions-trigger').click();
    await page.getByTestId('block-delete').click();
    await expect(page.locator('.exocortex-editor blockquote')).toHaveCount(0);
    await expect(page.getByTestId('destructive-confirm')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.exocortex-editor blockquote')).toContainText('Ein Zitat');
  });

  /*
   * The handle has to survive the pointer standing still.
   *
   * `DragHandle` re-registers its ProseMirror plugin whenever `onNodeChange`
   * changes identity, and registering hides the handle element again. With an
   * inline callback the handle therefore only existed between two `mousemove`
   * events: it was visible while the mouse travelled and gone the instant it
   * stopped. Hence the wait before the assertion.
   */
  test('keeps the block handle visible while the pointer rests on a block', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Ein Block');
    await page.keyboard.press('End');

    const block = page.locator('.exocortex-editor p', { hasText: 'Ein Block' }).first();
    const box = await block.boundingBox();
    if (box === null) throw new Error('block has no layout');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 8 });

    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(handle).toBeVisible();

    // And the actions on it act on the hovered block, not on the cursor's.
    await handle.click();
    await page.getByTestId('block-duplicate').click();
    await expect(page.locator('.exocortex-editor p', { hasText: 'Ein Block' })).toHaveCount(2);
  });

  /*
   * The pointer has to be able to travel from the text to the handle.
   *
   * The handle is a sibling of the editor, and the plugin hides it as soon as
   * the pointer leaves the editor towards anything else. Offsetting the handle
   * out of the collapse lane (the test below) put a lane of dead space between
   * the two: the handle vanished halfway there and was unreachable on every
   * block except a heading, whose disclosure button happens to sit in that
   * lane and belongs to the editor. The steps matter -- a single jump onto the
   * handle never crosses the gap.
   */
  test('keeps the block handle reachable when the pointer moves out to it', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Ein Absatz ohne Überschrift');

    const block = page.locator('.exocortex-editor p', { hasText: 'Ein Absatz ohne' }).first();
    const box = await block.boundingBox();
    if (box === null) throw new Error('block has no layout');
    const middle = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, middle);
    await page.mouse.move(box.x + 8, middle, { steps: 8 });

    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();
    const handleBox = await handle.boundingBox();
    if (handleBox === null) throw new Error('the handle has no layout');

    await page.mouse.move(handleBox.x + handleBox.width / 2, middle, { steps: 12 });
    await expect(handle).toBeVisible();
    await handle.click();
    await expect(page.getByTestId('block-duplicate')).toBeVisible();
  });

  /*
   * The interaction gutter has two lanes, and they are not allowed to share
   * pixels (issue #88).
   *
   * The block handle used to be placed flush against the block, which is
   * exactly where a collapsible heading puts its disclosure button. The button
   * was still in the DOM and still counted as visible, so only a real click
   * shows the bug: the handle lay on top of it and took the pointer event, and
   * the section could not be collapsed while the handle was showing.
   */
  test('keeps a heading collapsible while the block handle is showing', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('# Abschnitt');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Inhalt des Abschnitts');

    const heading = page.locator('.exocortex-editor h1', { hasText: 'Abschnitt' }).first();
    const body = page.locator('.exocortex-editor p', { hasText: 'Inhalt des Abschnitts' }).first();
    const toggle = page.getByTestId('heading-toggle').first();
    await expect(toggle).toBeVisible();

    const box = await heading.boundingBox();
    if (box === null) throw new Error('heading has no layout');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 8 });

    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();

    const handleBox = await handle.boundingBox();
    const toggleBox = await toggle.boundingBox();
    if (handleBox === null || toggleBox === null) throw new Error('the gutter has no layout');
    expect(handleBox.x + handleBox.width).toBeLessThanOrEqual(toggleBox.x);

    // `click` runs its own hit test, so this fails if anything covers the
    // button -- which is the regression, not the assertion below it.
    await toggle.click();
    await expect(body).toBeHidden();

    await page.getByTestId('heading-toggle').first().click();
    await expect(body).toBeVisible();
  });

  /*
   * The other half of issue #88: a `full` page with both side panels pulled to
   * their maximum leaves the text almost at the left edge of the canvas, and
   * the handle sits left of the text. Without a reserved gutter it landed under
   * the navigation or was cut off by `AppMain`, which clips on purpose.
   */
  test('keeps the block handle inside the canvas on a full-width page', async ({ page }) => {
    // Both panels at their maximum width, so the editor column is as narrow as
    // a person can make it without resizing the window. The context panel has
    // no fixed ceiling since issue #246: a width past its limit is drawn at it.
    await presetPanelPreference(page, 'exocortex.sidebar', { open: true, width: 420 });
    await presetPanelPreference(page, 'exocortex.context', { open: true, width: 2000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Gutter ${Date.now().toString(36)}`);
    await expect(page.getByTestId('editor-surface')).toBeVisible();
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await expect(page.getByTestId('context-panel')).toBeVisible();

    await page.getByTestId('document-actions').click();
    await page.getByTestId('open-page-properties').click();
    await page.getByTestId('layout-full').click();
    await page.getByTestId('save-page-properties').click();
    await expect(page.locator('.exocortex-page')).toHaveAttribute('data-layout', 'full', {
      timeout: 15_000,
    });

    await page.getByTestId('editor-surface').click();
    await page.keyboard.type('Ein Block am linken Rand');

    const block = page.locator('.exocortex-editor p', { hasText: 'Ein Block am linken Rand' });
    const box = await block.first().boundingBox();
    if (box === null) throw new Error('block has no layout');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 8 });

    const handle = page.getByTestId('block-handle');
    await expect(handle).toBeVisible();

    const main = await page.locator('#exocortex-main').boundingBox();
    const handleBox = await handle.boundingBox();
    const insert = page.getByTestId('block-insert');
    const insertBox = await insert.boundingBox();
    if (main === null || handleBox === null || insertBox === null) {
      throw new Error('the gutter has no layout');
    }
    expect(insertBox.x).toBeGreaterThanOrEqual(main.x);
    expect(handleBox.x + handleBox.width).toBeLessThanOrEqual(main.x + main.width);

    // Inside the box is not the same as reachable: this click hit tests too.
    await insert.click();
    await expect(page.locator('.exocortex-editor p')).toHaveCount(2);
  });

  test('offers the code language picker inside a code block', async ({ page }) => {
    await openEditor(page);

    // The Markdown input rule is the fast path a daily user takes; it fires on the
    // whitespace after the fence, like every other input rule.
    await page.keyboard.type('``` ');
    await expect(page.locator('.exocortex-editor pre')).toHaveCount(1);

    await expect(page.getByTestId('code-block-toolbar')).toBeVisible();
    await page.getByTestId('code-language-trigger').click();
    await page.getByTestId('code-language-typescript').click();

    await page.keyboard.type('const x: number = 1;');
    // Highlighting is derived from the stored language name.
    await expect(page.locator('.exocortex-editor pre .hljs-keyword').first()).toBeVisible();
  });

  /**
   * Issue #304: the bar was a bubble over the caret. It covered the lines above
   * the one being written and moved with every arrow key. It now stands in the
   * block's top right corner, in a strip of its own, and shows on hover or
   * while the caret is in the block.
   */
  test('the code block bar stands in the corner, covers no code and keeps still', async ({
    page,
  }) => {
    await openEditor(page);
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    const long = 'x'.repeat(160);
    for (let line = 1; line <= 4; line += 1) {
      await page.keyboard.type(`const zeile${String(line)} = '${long}';`);
      if (line < 4) await page.keyboard.press('Enter');
    }
    await page.keyboard.press('ArrowUp');

    const bar = page.getByTestId('code-block-toolbar');
    const pre = page.locator('.exocortex-editor pre');
    await expect(bar).toBeVisible();

    const where = async (): Promise<{ bar: Box; pre: Box; code: Box }> => {
      const [barBox, preBox, codeBox] = await Promise.all([
        bar.boundingBox(),
        pre.boundingBox(),
        pre.locator('code').boundingBox(),
      ]);
      if (barBox === null || preBox === null || codeBox === null) {
        throw new Error('the code block has no layout');
      }
      return { bar: barBox, pre: preBox, code: codeBox };
    };
    const first = await where();
    // Inside the block's top right corner ...
    expect(first.bar.y).toBeGreaterThan(first.pre.y);
    expect(first.bar.y).toBeLessThan(first.pre.y + 12);
    expect(first.bar.x + first.bar.width).toBeLessThanOrEqual(first.pre.x + first.pre.width);
    expect(first.bar.x + first.bar.width).toBeGreaterThan(first.pre.x + first.pre.width - 12);
    // ... and above the first line, however far that line runs to the right.
    expect(first.bar.y + first.bar.height).toBeLessThanOrEqual(first.code.y);
    // The code sits in the middle: as much space below it as above (#342).
    const top = await pre.evaluate(
      (element) =>
        (
          globalThis as unknown as {
            getComputedStyle: (target: unknown) => { paddingTop: string };
          }
        ).getComputedStyle(element).paddingTop,
    );
    await expect(pre).toHaveCSS('padding-bottom', top);

    // The caret moving does not move the bar.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('End');
    const moved = await where();
    expect(moved.bar.x).toBeCloseTo(first.bar.x, 0);
    expect(moved.bar.y).toBeCloseTo(first.bar.y, 0);

    // Outside the block it is gone, and the pointer brings it back.
    await page.locator('.exocortex-editor p').first().click();
    await expect(bar).toHaveCount(0);
    await pre.hover({ position: { x: 40, y: 60 } });
    await expect(bar).toBeVisible();
    // The way from the code to the bar keeps it.
    await bar.hover();
    await page.getByTestId('code-language-trigger').click();
    await page.getByTestId('code-language-rust').click();
    await expect(pre.locator('code')).toHaveClass(/language-rust/);
    await page.mouse.move(5, 5);
    await page.locator('.exocortex-editor p').first().click();
    await expect(bar).toHaveCount(0);

    // The keyboard: Tab from the code into the bar, Escape back.
    await pre.click({ position: { x: 40, y: 60 } });
    await expect(bar).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('code-language-trigger')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('code-tidy')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('code-copy')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ProseMirror.exocortex-editor-canvas')).toBeFocused();
    await expect(bar).toBeVisible();
  });

  /**
   * Issue #342: the bar went away under a pointer resting on the block as soon
   * as a change arrived from another session, and came back only once the
   * pointer crossed into another element. Such a change replaces the whole
   * document, so mapping the hovered position through it called the block
   * deleted although it still stood under the pointer.
   */
  test('the code block bar stays under a resting pointer while another session writes', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await page.keyboard.type('echo eins');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('Danach');
    await page.locator('.exocortex-editor p').first().click();

    const bar = page.getByTestId('code-block-toolbar');
    const pre = page.locator('.exocortex-editor pre');
    await expect(bar).toHaveCount(0);
    const box = await pre.boundingBox();
    if (box === null) throw new Error('the code block has no layout');
    // Straight onto the code, in one jump, the way a quick hand arrives.
    await page.mouse.move(5, 5);
    await page.mouse.move(box.x + 60, box.y + box.height / 2);
    await expect(bar).toBeVisible();

    const other = await browser.newContext({ storageState: storageStatePath('johanna') });
    try {
      const second = await other.newPage();
      await second.goto(page.url());
      await second.locator('.exocortex-editor p').last().click();
      await second.keyboard.press('End');
      await second.keyboard.type(' und mehr');
      await expect(page.locator('.exocortex-editor p').last()).toHaveText('Danach und mehr');
    } finally {
      await other.close();
    }
    await expect(bar).toBeVisible();
    // A step within the same line, crossing no element, keeps it as well.
    await page.mouse.move(box.x + 64, box.y + box.height / 2);
    await expect(bar).toBeVisible();
  });

  /**
   * Issue #324: "Code aufräumen" takes the whitespace at line ends and the
   * blank lines at the block's edges, keeps the indentation, and is one step
   * for Strg+Z; the palette offers it while the caret is in the block.
   */
  test('tidies a code block in one step, from its bar and from the palette', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await page.keyboard.press('Enter');
    await page.keyboard.type('let a = 1;   ');
    await page.keyboard.press('Enter');
    await page.keyboard.type('  let b = 2; ');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    // Typing and tidying must be two steps; the history merges what arrives
    // within its capture window.
    await page.waitForTimeout(800);

    const code = (): Promise<string> =>
      page.locator('.ProseMirror.exocortex-editor-canvas').evaluate((element) => {
        const handle = element as unknown as {
          editor: { state: { doc: { descendants: (f: (node: TidyNode) => boolean) => void } } };
        };
        interface TidyNode {
          type: { name: string };
          textContent: string;
        }
        let text = '';
        handle.editor.state.doc.descendants((node) => {
          if (node.type.name === 'codeBlock') text = node.textContent;
          return node.type.name !== 'codeBlock';
        });
        return text;
      });
    const messy = '\nlet a = 1;   \n  let b = 2; \n\n';
    await expect.poll(code).toBe(messy);

    await page.getByTestId('code-tidy').click();
    await expect.poll(code).toBe('let a = 1;\n  let b = 2;');
    await expect(page.getByTestId('code-tidy')).toHaveAttribute('aria-label', 'Code aufgeräumt');

    await page.keyboard.press('Control+z');
    await expect.poll(code).toBe(messy);
    await expect(page.locator('.exocortex-editor p').first()).toHaveText('Davor');

    // The palette, with the caret still in the block.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Code aufräumen');
    await page.getByRole('option', { name: 'Code aufräumen', exact: true }).click();
    await expect.poll(code).toBe('let a = 1;\n  let b = 2;');

    // Outside a code block the palette does not offer it.
    await page.locator('.exocortex-editor p').first().click();
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Code aufräumen');
    await expect(page.getByRole('option', { name: 'Code aufräumen', exact: true })).toHaveCount(0);
  });

  /**
   * Issue #317: a block without a language was coloured by a guessed one, and a
   * language picked from the bar while the caret stood elsewhere kept the old
   * colours until the page was reloaded.
   */
  test('a code block recolours at once and stays plain without a language', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await page.keyboard.insertText('user@host:~$ rsync -av --progress src/ dst/');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('total size is 2,044,808  speedup is 20,047.14');

    const pre = page.locator('.exocortex-editor pre');
    const coloured = pre.locator('[class*="hljs-"]');
    const pick = async (value: string): Promise<void> => {
      // The caret elsewhere, the bar from the pointer: the path that kept the
      // stale colours.
      await page.locator('.exocortex-editor p').first().click();
      await pre.hover({ position: { x: 60, y: 60 } });
      await page.getByTestId('code-language-trigger').click();
      await page.getByTestId(`code-language-${value}`).click();
      await page.mouse.move(5, 5);
    };

    // No language: plain, not guessed.
    await expect(coloured).toHaveCount(0);

    await pick('console');
    await expect(pre.locator('.hljs-meta.prompt_')).toHaveText('user@host:~$ ');
    await expect(pre.locator('.hljs-title')).toHaveText('rsync');
    await expect(pre.locator('.hljs-attr')).toHaveText(['-av', '--progress']);

    await pick('none');
    await expect(coloured).toHaveCount(0);

    // "Shell" with an unmistakable prompt in it is read as a session too; the
    // stored language stays bash.
    await pick('bash');
    await expect(pre.locator('code')).toHaveClass(/language-bash/);
    await expect(pre.locator('.hljs-meta.prompt_')).toHaveText('user@host:~$ ');
    await expect(pre.locator('.hljs-attr')).toHaveText(['-av', '--progress']);
  });

  /**
   * Issue #321: pale line numbers in a code block's left margin, on hover by
   * default. What only a browser proves: a wrapped line has one number, the
   * code does not move when they appear, and a copy carries none of them.
   */
  test('a code block numbers its lines on hover and copies none of them', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await page.keyboard.insertText('eins');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(`zwei ${'lang '.repeat(80)}`.trim());
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('drei');

    const pre = page.locator('.exocortex-editor pre');
    const numbers = pre.locator('.exocortex-code-line-number');
    await expect(numbers).toHaveCount(3);
    const lines = await numbers.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-line')),
    );
    expect(lines).toEqual(['1', '2', '3']);

    // Hidden until the pointer rests on the block, and the code stays put.
    await page.mouse.move(5, 5);
    await expect(numbers.first()).toHaveCSS('opacity', '0');
    const textBox = async (): Promise<Box> => {
      const box = await pre.locator('code').boundingBox();
      if (box === null) throw new Error('the code has no layout');
      return box;
    };
    const before = await textBox();
    await pre.hover({ position: { x: 200, y: 60 } });
    await expect(numbers.first()).toHaveCSS('opacity', '1');
    expect(await textBox()).toEqual(before);

    // The wrapped second line: one number, at its first row, left of the code.
    const second = await numbers.nth(1).boundingBox();
    const third = await numbers.nth(2).boundingBox();
    if (second === null || third === null) throw new Error('a number has no layout');
    expect(third.y - second.y).toBeGreaterThan(second.height * 1.5);
    expect(second.x + second.width).toBeLessThanOrEqual(before.x);

    // A copy of the whole block carries the code and no number.
    await pre.click({ position: { x: 200, y: 50 } });
    await page.keyboard.press('ControlOrMeta+a');
    const copied = await page.getByTestId('editor-surface').evaluate((element) => {
      const browser = globalThis as unknown as ClipboardBrowser;
      const data = new browser.DataTransfer();
      element.dispatchEvent(
        new browser.ClipboardEvent('copy', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }) as Event,
      );
      return data.getData('text/plain');
    });
    expect(copied.startsWith('eins\nzwei lang')).toBe(true);
    expect(copied.endsWith('\ndrei')).toBe(true);
  });

  /**
   * Issue #261: `Strg+A` in a code block selected the whole page, so the next
   * keystroke replaced it. The keymap is unit-tested in `packages/editor`; what
   * only a browser proves is the rest of the promise: the native selection,
   * cutting and the Yjs undo that brings the code back.
   */
  test('Strg+A in a code block selects the code before the page', async ({ page }) => {
    await openEditor(page);
    const paragraph = page.locator('.exocortex-editor > p').first();
    const code = page.locator('.exocortex-editor pre');

    await page.keyboard.type('Bleibt stehen');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await expect(code).toHaveCount(1);
    await page.keyboard.type('const a = 1;');
    await page.keyboard.press('Enter');
    await page.keyboard.type('const b = 2;');
    // The undo manager groups edits closer than its capture timeout; a pause
    // keeps the code and its replacement two steps, as they are for a person.
    await page.waitForTimeout(800);

    // The e2e project has no DOM library; this is the slice of it used here.
    interface BrowserSelection {
      getSelection(): { toString(): string } | null;
    }
    const selection = (): Promise<string> =>
      page.evaluate(
        () => (globalThis as unknown as BrowserSelection).getSelection()?.toString() ?? '',
      );

    // First press: the code, and nothing above it.
    await page.keyboard.press('Control+a');
    await expect.poll(selection).toBe('const a = 1;\nconst b = 2;');

    // Typing replaces the code only, and Strg+Z brings it back.
    await page.keyboard.type('neu');
    await expect(code).toHaveText('neu');
    await expect(paragraph).toHaveText('Bleibt stehen');
    await page.keyboard.press('Control+z');
    await expect(code).toHaveText('const a = 1;\nconst b = 2;');

    // Cutting takes the code only.
    await page.keyboard.press('Control+a');
    await expect.poll(selection).toBe('const a = 1;\nconst b = 2;');
    await page.keyboard.press('Control+x');
    await expect(code).toHaveText('');
    await expect(paragraph).toHaveText('Bleibt stehen');

    // In an empty code block the first press still stays inside it, and the
    // second one takes the page.
    await page.keyboard.press('Control+a');
    await expect.poll(selection).toBe('');
    await page.keyboard.press('Control+a');
    await expect.poll(selection).toContain('Bleibt stehen');
    await page.keyboard.press('ArrowRight');
    await expect(paragraph).toHaveText('Bleibt stehen');
  });

  /**
   * Issue #263: like Notion, the first press selects the block the caret is
   * in, whatever block it is, and every further press widens: a list item
   * with its nested items, a toggle, a column, then the page. The keymap is
   * unit-tested in `packages/editor`; the browser proves the native
   * selection, that copying a list item keeps it a list, cutting and the
   * Yjs undo.
   */
  test('Strg+A starts at the line and widens block by block', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Alles ${Date.now().toString(36)}`);
    const markdown = [
      'Davor alpha',
      '- Oben\n  - Mitte\n    - Unten\n- Daneben',
      ':::toggle Kopf\nInnen eins\n\nInnen zwei\n:::',
      '::::columns\n:::column\nLinks eins\n\nLinks zwei\n:::\n:::column\nRechts\n:::\n::::',
      'Ende omega',
    ].join('\n\n');
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: `${markdown}\n`, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    // A fresh load, so no marker of the write sits in the document.
    await page.reload();
    const paragraph = (text: string) => page.locator('.exocortex-editor p', { hasText: text });
    await expect(paragraph('Ende omega')).toBeVisible({ timeout: 30_000 });

    // The e2e project has no DOM library; this is the slice of it used here.
    interface BrowserSelection {
      getSelection(): { toString(): string } | null;
    }
    const selection = (): Promise<string> =>
      page.evaluate(() =>
        ((globalThis as unknown as BrowserSelection).getSelection()?.toString() ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
      );
    const press = async (expected: string): Promise<void> => {
      await page.keyboard.press('Control+a');
      await expect.poll(selection).toBe(expected);
    };

    // A paragraph: its line, then the page.
    await paragraph('Davor alpha').click();
    await press('Davor alpha');
    await page.keyboard.press('Control+a');
    await expect.poll(selection).toContain('Ende omega');
    await expect.poll(selection).toContain('Davor alpha');

    // A list item: its line, the item with its nested items, the item above.
    await paragraph('Mitte').click();
    await press('Mitte');
    await press('Mitte Unten');
    await press('Oben Mitte Unten');

    // A toggle and a column: the line, then the block around it.
    await paragraph('Innen zwei').click();
    await press('Innen zwei');
    await press('Kopf Innen eins Innen zwei');
    await paragraph('Links eins').click();
    await press('Links eins');
    await press('Links eins Links zwei');

    // Copying the item with its nested items and pasting it into an empty
    // line brings a list, not a run of paragraphs.
    await paragraph('Mitte').click();
    await press('Mitte');
    await press('Mitte Unten');
    const editor = page.locator('.ProseMirror.exocortex-editor-canvas');
    const copied = await editor.evaluate((element) => {
      // The e2e workspace compiles without the DOM library; the browser has it.
      const browser = globalThis as unknown as ClipboardBrowser;
      const data = new browser.DataTransfer();
      element.dispatchEvent(
        new browser.ClipboardEvent('copy', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }) as Event,
      );
      return data.getData('text/html');
    });
    expect(copied).toContain('<li');
    await paragraph('Ende omega').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await editor.evaluate((element, html) => {
      const browser = globalThis as unknown as ClipboardBrowser;
      const data = new browser.DataTransfer();
      data.setData('text/html', html);
      data.setData('text/plain', 'Mitte\nUnten');
      element.dispatchEvent(
        new browser.ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }) as Event,
      );
    }, copied);
    const lastList = page.locator('.ProseMirror.exocortex-editor-canvas > ul').last();
    await expect(page.locator('.ProseMirror.exocortex-editor-canvas > ul')).toHaveCount(2);
    await expect(lastList.locator('li li')).toHaveText('Unten');
    await expect(lastList.locator(':scope > li > p')).toHaveText('Mitte');

    // Typing after the first press replaces the line only, and Strg+Z
    // brings it back. The pause keeps the paste and the typing two steps.
    await page.waitForTimeout(800);
    await paragraph('Davor alpha').click();
    await press('Davor alpha');
    await page.keyboard.type('neu');
    await expect(page.locator('.ProseMirror.exocortex-editor-canvas > p').first()).toHaveText(
      'neu',
    );
    await expect(paragraph('Oben')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(paragraph('Davor alpha')).toBeVisible();

    // Cutting the item with its nested items takes those and nothing else.
    await page.waitForTimeout(800);
    const firstList = page.locator('.ProseMirror.exocortex-editor-canvas > ul').first();
    await firstList.locator('p', { hasText: 'Mitte' }).click();
    await press('Mitte');
    await press('Mitte Unten');
    await page.keyboard.press('Control+x');
    await expect(firstList).not.toContainText('Mitte');
    await expect(firstList).not.toContainText('Unten');
    await expect(firstList).toContainText('Oben');
    await expect(firstList).toContainText('Daneben');
    await page.keyboard.press('Control+z');
    await expect(firstList).toContainText('Unten');
  });

  /**
   * Issue #251: `Shift+ArrowDown` turned any text selection into a selection of
   * whole blocks, anchored at the start of the paragraph (the drag handle's
   * node range bound the key), and a selection growing sideways stopped in
   * front of a divider, a formula or a table. The keymap is unit-tested in
   * `packages/editor`; what only a browser proves is the native half: that
   * the rest is the browser's own text selection, through lists and code.
   */
  test('Shift+arrow keys grow a text selection across every kind of block', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Auswahl ${Date.now().toString(36)}`);
    const markdown = [
      'Erster Absatz alpha',
      '- Punkt eins\n- Punkt zwei',
      '```js\ncode eins\ncode zwei\n```',
      'Nach Code gamma',
      '---',
      'Nach Linie delta',
      '$$\nx^2 + y^2\n$$',
      'Nach Formel zeta',
      '> Zitat eta',
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
      'Ende omega',
    ].join('\n\n');
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: `${markdown}\n`, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    // A fresh load, so no marker of the write sits in the document.
    await page.reload();
    const paragraph = (text: string) => page.locator('.exocortex-editor p', { hasText: text });
    await expect(paragraph('Ende omega')).toBeVisible({ timeout: 30_000 });

    // The e2e project has no DOM library; this is the slice of it used here.
    interface BrowserSelection {
      getSelection(): { toString(): string } | null;
    }
    const selection = (): Promise<string> =>
      page.evaluate(
        () => (globalThis as unknown as BrowserSelection).getSelection()?.toString() ?? '',
      );
    const pressUntil = async (key: string, done: (text: string) => boolean): Promise<string> => {
      for (let press = 0; press < 200; press += 1) {
        await page.keyboard.press(key);
        const text = await selection();
        if (done(text)) return text;
      }
      return selection();
    };

    // Down from the middle of a line: the anchor stays where the caret was.
    await paragraph('Erster Absatz alpha').click();
    await page.keyboard.press('Home');
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    expect(await selection()).toMatch(/^ Absatz alpha/);
    const down = await pressUntil('Shift+ArrowDown', (text) => text.includes('Ende'));
    expect(down).toMatch(/^ Absatz alpha/);
    for (const text of ['Punkt zwei', 'code zwei', 'Nach Linie delta', 'Zitat eta', 'Ende']) {
      expect(down).toContain(text);
    }
    // And up again, past the anchor.
    const up = await pressUntil('Shift+ArrowUp', (text) => text.startsWith('Erster'));
    expect(up).toBe('Erster');

    // Sideways from the end of a paragraph, over a divider, a formula and a table.
    await paragraph('Nach Code gamma').click();
    await page.keyboard.press('End');
    const right = await pressUntil('Shift+ArrowRight', (text) => text.includes('Ende omega'));
    expect(right).toContain('Nach Linie delta');
    expect(right).toContain('Ende omega');
    expect(right).not.toContain('gamma');

    await paragraph('Ende omega').click();
    await page.keyboard.press('End');
    const left = await pressUntil('Shift+ArrowLeft', (text) => text.includes('Code gamma'));
    expect(left).toContain('Nach Formel zeta');
    expect(left).toMatch(/Ende omega$/);
  });

  /**
   * Issue #240: below a list and a block in between, the empty line previews
   * the next point and `Tab` continues the list. The rules are unit-tested in
   * `packages/editor`; what only a browser proves is that the preview is drawn,
   * that the browser hands `Tab` to the editor instead of moving the focus, and
   * that the Yjs undo takes the continuation back in one step.
   */
  test('Tab continues a numbered list across a quote', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Liste ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: '1. eins\n2. zwei\n\n> Zitat dazwischen\n\nweg\n', mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    // A fresh load, so no marker of the write sits in the document.
    await page.reload();
    const line = page.locator('.exocortex-editor p', { hasText: 'weg' });
    await expect(line).toBeVisible({ timeout: 30_000 });

    // Empty the last line: the caret now stands below the quote.
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Backspace');
    const ghost = page.locator('.exocortex-editor p.exocortex-list-ghost');
    await expect(ghost).toHaveAttribute('data-list-ghost-marker', '3.');
    await expect(ghost).toHaveAttribute('data-placeholder', /.+/);
    await page.waitForTimeout(800);

    // Tab makes it the third point, in a list that counts on after the quote.
    await page.keyboard.press('Tab');
    const continued = page.locator('.exocortex-editor blockquote + ol');
    await expect(continued).toHaveAttribute('start', '3');
    await expect(ghost).toHaveCount(0);
    // Apart from the typing, or the undo manager makes both one step.
    await page.waitForTimeout(800);
    await page.keyboard.type('drei');
    await expect(continued.locator('li')).toHaveText('drei');

    // One undo step for the typing, one for the continuation.
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(continued.locator('li')).toHaveText('');
    await page.keyboard.press('Control+z');
    await expect(continued).toHaveCount(0);
    await expect(page.locator('.exocortex-editor ol')).toHaveCount(1);

    // Typing instead keeps the line a paragraph.
    await expect(ghost).toHaveCount(1);
    await page.keyboard.type('Absatz');
    await expect(page.locator('.exocortex-editor blockquote + p')).toHaveText('Absatz');
    await expect(ghost).toHaveCount(0);
  });

  /**
   * Issue #250: a nested list's marker says its depth, a disc, a circle, a
   * square and 1., a., i., in the editor and on the public link, which reads
   * the page through the Markdown renderer instead. A task keeps its box, and
   * the pale marker of a continuation is the one of its level. The table is
   * unit-tested in `packages/editor`; what only a browser proves is what the
   * stylesheet really draws.
   */
  test('nested lists change their marker with the depth, everywhere', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Ebenen ${Date.now().toString(36)}`);
    const markdown = [
      '- [ ] Aufgabe',
      '  - [ ] Unteraufgabe',
      '',
      'Absatz',
      '',
      '- eins',
      '  - zwei',
      '    - drei',
      '      - vier',
      '',
      'Absatz',
      '',
      '1. eins',
      '   1. zwei',
      '      1. drei',
      '',
      'weg',
      '',
    ].join('\n');
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    await expect(surface.getByText('vier', { exact: true })).toBeVisible({ timeout: 30_000 });

    /** The marker style of every list of one kind, outermost first. */
    const styles = (root: Locator, selector: string) =>
      root.locator(selector).evaluateAll((lists) => {
        // The e2e project has no DOM library: the browser's globals are typed here.
        const browser = globalThis as unknown as {
          getComputedStyle: (target: unknown) => { listStyleType: string };
        };
        return lists.map((list) => browser.getComputedStyle(list).listStyleType);
      });

    await expect
      .poll(() => styles(surface, 'ul:not([data-type])'))
      .toEqual(['disc', 'circle', 'square', 'disc']);
    await expect
      .poll(() => styles(surface, 'ol'))
      .toEqual(['decimal', 'lower-alpha', 'lower-roman']);
    await expect.poll(() => styles(surface, "ul[data-type='taskList']")).toEqual(['none', 'none']);

    // Right below the numbered list the next point joins its deepest level,
    // so the preview counts on in that level's numerals.
    const line = surface.locator(':scope > p', { hasText: 'weg' });
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Backspace');
    const ghost = surface.locator('p.exocortex-list-ghost');
    await expect(ghost).toHaveAttribute('data-list-ghost-marker', 'ii.');
    await page.keyboard.type('weg');
    await expect(ghost).toHaveCount(0);

    // The public link draws the same markers through the Markdown reader.
    const granted = await page.request.post(`/api/documents/${documentId}/shares`, {
      data: { kind: 'PUBLIC_LINK', scope: 'PAGE_ONLY' },
    });
    expect(granted.status(), await granted.text()).toBe(201);
    const { share } = (await granted.json()) as { share: { id: string; token: string } };
    try {
      // The reader shows the stored Markdown, which the worker derives a
      // moment after the write.
      const reader = page.locator('article');
      await expect
        .poll(
          async () => {
            await page.goto(`/freigabe/${share.token}`);
            return reader.getByText('vier', { exact: true }).count();
          },
          { timeout: 60_000 },
        )
        .toBe(1);
      // The tasks first, which the reader shows as bullets, then the bullets.
      expect(await styles(reader, 'ul.exocortex-list')).toEqual([
        'disc',
        'circle',
        'disc',
        'circle',
        'square',
        'disc',
      ]);
      expect(await styles(reader, 'ol.exocortex-list')).toEqual([
        'decimal',
        'lower-alpha',
        'lower-roman',
      ]);
    } finally {
      await page.request.delete(`/api/shares/${share.id}`);
    }
  });

  /**
   * Issue #302: `Backspace` in the empty line below a list removes the line
   * and puts the caret after the last point, in one press, also when that
   * point is a sub-point. Before, the first presses wrapped the line into the
   * list where the preview of #240 had already drawn it, so nothing changed on
   * screen. Unit-tested in `packages/editor`; what only a browser proves is the
   * real key, the real caret and the Yjs undo.
   */
  test('Backspace below a list goes back into it in one press', async ({ page }) => {
    await openEditor(page);
    const surface = page.getByTestId('editor-surface');
    await page.keyboard.type('- eins');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('unter');
    // Out of the sub-list, out of the list: the line below it.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    const line = surface.locator(':scope > ul + p');
    await expect(line).toHaveClass(/exocortex-list-ghost/);
    await page.waitForTimeout(800);

    await page.keyboard.press('Backspace');
    await expect(line).toHaveCount(0);
    await expect(surface.locator('li')).toHaveCount(2);
    await page.waitForTimeout(800);

    // One undo brings the line back, and the next press leaves it again.
    await page.keyboard.press('Control+z');
    await expect(line).toHaveCount(1);
    await expect(surface.locator('li')).toHaveCount(2);
    await line.click();
    await page.keyboard.press('Backspace');
    await expect(line).toHaveCount(0);
    await page.keyboard.type('!');
    await expect(surface.locator('ul ul > li')).toHaveText('unter!');
    await expect(surface.locator('li')).toHaveCount(2);
  });

  /**
   * Issue #318: a code block made under a list item's text took the text with
   * it and left the list split around it. The rule (an empty line becomes the
   * block, text stays where it is) is unit-tested beside `placeCodeBlock`;
   * what only a browser proves is the real keys, the slash menu and the Yjs
   * undo taking the block back in one step.
   */
  test('a code block under a list item leaves the item its text', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Code in Liste ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: {
        markdown: '- Alpha\n  - Beta\n- Gamma\n\n1. Eins\n2. Zwei\n\n- [ ] Aufgabe\n\nEnde\n',
        mode: 'replace',
      },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    const itemText = (text: string): Locator =>
      surface.locator('li p', { hasText: new RegExp(`^${text}$`) });
    await expect(itemText('Aufgabe')).toBeVisible({ timeout: 30_000 });
    await waitForCollaboration(page);
    const code = surface.locator('pre');

    // Stefan's way: a fresh line under a sub-item with Umschalt+Enter, then
    // "/code". The block is empty and stands inside the sub-item, under Beta.
    await itemText('Beta').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Enter');
    await page.waitForTimeout(800);
    await page.keyboard.type('/code');
    await expect(page.getByTestId('slash-option-code-block')).toBeVisible();
    await page.keyboard.press('Enter');
    const nested = surface.locator('ul ul > li > pre');
    await expect(nested).toHaveCount(1);
    await expect(nested).toHaveText('');
    await expect(itemText('Beta')).toHaveCount(1);
    await expect(surface.locator(':scope > ul')).toHaveCount(2);
    // Apart from the block, or the undo manager makes both one step.
    await page.waitForTimeout(800);
    await page.keyboard.type('npm test');
    await expect(nested).toHaveText('npm test');

    // Typing and the block are two steps; the second takes the block back.
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(nested).toHaveText('');
    await page.keyboard.press('Control+z');
    await expect(code).toHaveCount(0);
    await expect(surface.locator('li p', { hasText: /^Beta/ })).toHaveCount(1);
    await expect(surface.locator(':scope > ul')).toHaveCount(2);

    // The fence after Umschalt+Enter in a task: the same place, and a language.
    await itemText('Aufgabe').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('```bash ');
    const inTask = surface.locator('ul[data-type="taskList"] li pre');
    await expect(inTask).toHaveCount(1);
    await expect(inTask.locator('code')).toHaveClass(/language-bash/);
    await expect(itemText('Aufgabe')).toHaveCount(1);
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(code).toHaveCount(0);

    // An empty point becomes the block itself, and the list splits around it.
    await itemText('Eins').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    await page.keyboard.type('/code');
    await expect(page.getByTestId('slash-option-code-block')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(surface.locator(':scope > ol + pre + ol')).toHaveCount(1);
    await expect(itemText('Eins')).toHaveCount(1);
    await expect(itemText('Zwei')).toHaveCount(1);
  });

  /**
   * Issue #319: removing the empty lines above a code block from its first
   * character broke the block as soon as the last line was gone; its lines
   * leaked into the paragraph above, or into the last point of a list. The
   * rule (one key removes at most one empty line, nothing ever joins a code
   * block) is unit-tested in `code-block-edges.test.ts`; what only a browser
   * proves is the real keys, the real caret and the Yjs undo.
   */
  test('Backspace and Delete next to a code block never break it apart', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Code-Kante ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: {
        markdown:
          'Oben\n\n```\nzeile1\nzeile2\n```\n\n- Alpha\n- Beta\n\n```\nlisten1\nlisten2\n```\n',
        mode: 'replace',
      },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    const top = surface.locator(':scope > p', { hasText: /^Oben/ });
    const code = surface.locator(':scope > pre');
    const first = code.filter({ hasText: 'zeile1' });
    const second = code.filter({ hasText: 'listen1' });
    const lines = surface.locator(':scope > p');
    const beta = surface.locator('li p', { hasText: /^Beta/ });
    await expect(second).toBeVisible({ timeout: 30_000 });
    await waitForCollaboration(page);

    // Two empty lines under "Oben", made with the keyboard.
    await top.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(lines).toHaveCount(3);
    await page.waitForTimeout(800);

    // From the first character of the code: each press removes one empty
    // line, the block moves up and stays whole. Apart, so each is a step.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    await expect(lines).toHaveCount(2);
    await page.waitForTimeout(800);
    await page.keyboard.press('Backspace');
    await expect(lines).toHaveCount(1);
    await expect(code).toHaveCount(2);
    await page.waitForTimeout(800);

    // No empty line left: the caret goes up to "Oben", nothing joins.
    await page.keyboard.press('Backspace');
    await expect(code).toHaveCount(2);
    await expect(top).toHaveText('Oben');
    await page.keyboard.type('!');
    await expect(top).toHaveText('Oben!');
    await expect(first).toHaveText(/^zeile1\s*zeile2$/);
    // Delete at the end of the line above leaves the code where it is.
    await page.keyboard.press('Delete');
    await expect(top).toHaveText('Oben!');
    await expect(code).toHaveCount(2);

    // After a list: the caret goes to the end of the last point.
    await page.waitForTimeout(800);
    await beta.click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('?');
    await expect(beta).toHaveText('Beta?');
    await expect(second).toHaveText(/^listen1\s*listen2$/);
    await page.keyboard.press('Delete');
    await expect(beta).toHaveText('Beta?');
    await expect(code).toHaveCount(2);

    // One undo per step: the second empty line comes back on its own.
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(beta).toHaveText('Beta');
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(top).toHaveText('Oben');
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(lines).toHaveCount(2);
    await expect(code).toHaveCount(2);
  });

  /**
   * Issue #227: the hint stands in the one empty line being written in, set
   * apart from text, and nowhere else. The rules are unit-tested in
   * `packages/editor`; what only a browser proves is the real focus, the real
   * Yjs undo, a second tab writing into the line, and that nothing of it is
   * stored.
   */
  test('the empty-line hint follows the caret and leaves nothing behind', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Hinweis ${Date.now().toString(36)}`);
    const surface = page.getByTestId('editor-surface');
    const hinted = surface.locator('.is-empty');
    await surface.click();

    // A line left empty keeps no hint: only the one the caret is in has it.
    await page.keyboard.type('eins');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(hinted).toHaveCount(1);
    await expect(surface.locator(':scope > p')).toHaveCount(3);
    await expect(surface.locator(':scope > p').nth(2)).toHaveClass(/is-empty/);
    // The e2e project is typed against Node alone, hence the cast.
    const slant = await hinted.evaluate((line) => {
      const view = globalThis as unknown as {
        getComputedStyle: (node: object, pseudo: string) => { fontStyle: string };
      };
      return view.getComputedStyle(line, '::before').fontStyle;
    });
    expect(slant).toBe('italic');

    // Typing removes it, the undo brings it back in the same line.
    await page.waitForTimeout(800);
    await page.keyboard.type('x');
    await expect(hinted).toHaveCount(0);
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+z');
    await expect(surface.locator(':scope > p').nth(2)).toHaveClass(/is-empty/);
    await expect(hinted).toHaveCount(1);

    // In a list point, and gone with the focus.
    await page.keyboard.type('- a');
    await page.keyboard.press('Enter');
    const point = surface.locator('ul > li').nth(1);
    await expect(point.locator('p')).toHaveClass(/is-empty/);
    await expect(hinted).toHaveCount(1);
    await page.getByTestId('document-title').focus();
    await expect(hinted).toHaveCount(0);
    await point.click();
    await expect(hinted).toHaveCount(1);

    // A second tab writes into the line this one is waiting in.
    const second = await page.context().newPage();
    try {
      await second.goto(page.url());
      const there = second.getByTestId('editor-surface');
      await expect(there.locator('ul > li')).toHaveCount(2, { timeout: 30_000 });
      await there.locator('ul > li').first().click();
      await second.keyboard.press('End');
      await second.keyboard.press('ArrowDown');
      await second.keyboard.type('von nebenan');
      // The other tab's caret wears a name label inside the point, so the
      // line's text is matched from its start.
      await expect(point).toHaveText(/^von nebenan/);
      await expect(hinted).toHaveCount(0);
    } finally {
      await second.close();
    }

    // Nothing of the hint is stored.
    await expect
      .poll(async () => {
        const exported = await page.request.get(`/api/documents/${documentId}/export/markdown`);
        return exported.text();
      })
      .toContain('von nebenan');
    const stored = await (
      await page.request.get(`/api/documents/${documentId}/export/markdown`)
    ).text();
    expect(stored).not.toContain('/“');
  });

  /**
   * Issue #257: below a last block that is not a paragraph there is a line to
   * write in, and it is made on use. The rules are unit-tested in
   * `packages/editor`, including that opening a page writes nothing; what only
   * a browser proves is that the space is really there to click into, that
   * the list continuation of #240 is offered in the line it makes, and that
   * the real arrow key reaches it from inside a table.
   */
  test('a page ending in a picture keeps a line to write in', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Zeile ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: '- eins\n- zwei\n\n![Symbol](/icons/icon-192.png)\n', mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    // A picture is drawn as a figure since #291; the line follows the figure.
    const image = surface.locator(':scope > figure[data-image] > img');
    await expect(image).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => image.evaluate((img) => img.naturalHeight)).toBeGreaterThan(0);

    // Opening the page made no paragraph: the line is only drawn.
    await expect(surface).toHaveAttribute('data-trailing-line', '');
    await expect(surface.locator(':scope > p')).toHaveCount(0);

    // A click into the space below the picture makes the line, and the list
    // above offers to continue in it (#240).
    const box = await image.boundingBox();
    if (box === null) throw new Error('image has no layout');
    await page.mouse.click(box.x + 24, box.y + box.height + 16);
    const line = surface.locator(':scope > figure[data-image] + p');
    await expect(line).toHaveCount(1);
    await expect(surface).not.toHaveAttribute('data-trailing-line');
    await expect(line).toHaveClass(/exocortex-list-ghost/);
    await expect(line).toHaveAttribute('data-list-ghost-marker', '•');

    await page.keyboard.type('weiter');
    await expect(line).toHaveText('weiter');
    await expect(surface.locator(':scope > p')).toHaveCount(1);
  });

  test('arrow down leaves a table at the end of the page into a new line', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Tabelle ${Date.now().toString(36)}`);
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown: '| a | b |\n| - | - |\n| unten | rechts |\n', mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    const cell = surface.locator('td', { hasText: 'unten' });
    await expect(cell).toBeVisible({ timeout: 30_000 });
    await expect(surface).toHaveAttribute('data-trailing-line', '');

    // From the first cell of the last row, not only the last cell.
    await cell.click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('danach');
    await expect(surface.locator(':scope > p')).toHaveText('danach');
    await expect(cell).toHaveText('unten');
  });

  /**
   * Issue #303: a page ending in a heading and a bare address (a paragraph
   * with a link in it) had no line below it: a click there only put the caret
   * behind the address, and arrow down went nowhere. Now both make the line,
   * the link is neither followed nor carried into what is typed next.
   */
  test('a page ending in a link keeps a line to write in', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    const documentId = await createPage(page, `Link ${Date.now().toString(36)}`);
    const markdown = '## Quellen\n\nhttps://example.com/artikel\n';
    const write = await page.request.post(`/api/documents/${documentId}/content`, {
      data: { markdown, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
    await page.reload();
    const surface = page.getByTestId('editor-surface');
    const link = surface.locator(':scope > p a');
    await expect(link).toBeVisible({ timeout: 30_000 });
    await expect(surface).toHaveAttribute('data-trailing-line', '');
    const pageUrl = page.url();

    // A click below the address makes the line, an empty one.
    const box = await surface.locator(':scope > p').boundingBox();
    if (box === null) throw new Error('paragraph has no layout');
    await page.mouse.click(box.x + 24, box.y + box.height + 16);
    const line = surface.locator(':scope > p').nth(1);
    await expect(line).toHaveCount(1);
    await expect(surface).not.toHaveAttribute('data-trailing-line');
    await page.keyboard.type('danach');
    await expect(line).toHaveText('danach');
    await expect(line.locator('a')).toHaveCount(0);
    expect(page.url()).toBe(pageUrl);

    // Arrow down from the end of the last paragraph does the same.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('weiter');
    await expect(surface.locator(':scope > p')).toHaveCount(3);
    await expect(surface.locator(':scope > p').nth(2)).toHaveText('weiter');
    await expect(link).toHaveText('https://example.com/artikel');
  });

  test('offers table controls inside a table', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/tabelle');
    await page.getByTestId('slash-option-table').click();
    await expect(page.locator('.exocortex-editor table')).toHaveCount(1);

    const rows = page.locator('.exocortex-editor table tr');
    const cells = page.locator('.exocortex-editor table tr').first().locator('th, td');
    const rowsBefore = await rows.count();
    const columnsBefore = await cells.count();

    await expect(page.getByTestId('table-toolbar')).toBeVisible();
    await page.getByTestId('table-add-row').click();
    await expect(rows).toHaveCount(rowsBefore + 1);
    await page.getByTestId('table-add-column').click();
    await expect(cells).toHaveCount(columnsBefore + 1);

    // A table that can only grow is half a table.
    await page.getByTestId('table-delete-row').click();
    await expect(rows).toHaveCount(rowsBefore);
    await page.getByTestId('table-delete-column').click();
    await expect(cells).toHaveCount(columnsBefore);
  });

  // Issue #333: the toolbar followed the caret and sat on the lines above it,
  // in the very cell being written. It is anchored to the cell now.
  test('keeps the table controls off the cell being written in', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/tabelle');
    await page.getByTestId('slash-option-table').click();
    const cell = page.locator('.exocortex-editor table tr').nth(1).locator('td').first();
    await cell.click();
    for (const line of ['erste Zeile', 'zweite Zeile', 'dritte Zeile']) {
      await page.keyboard.type(line);
      await page.keyboard.press('Shift+Enter');
    }
    await page.keyboard.type('vierte Zeile');

    const toolbar = page.getByTestId('table-toolbar');
    await expect(toolbar).toBeVisible();
    await expect
      .poll(async () => {
        const [bar, box] = await Promise.all([toolbar.boundingBox(), cell.boundingBox()]);
        if (bar === null || box === null) return 'unmeasured';
        const overlaps = bar.y < box.y + box.height && bar.y + bar.height > box.y;
        return overlaps ? 'over the cell' : 'beside the cell';
      })
      .toBe('beside the cell');
  });

  /**
   * Issue #91: the two protections against losing a table by accident.
   *
   * Both halves only exist in a browser. The dialog is a component that unmounts
   * with its bubble menu if it is rendered in the wrong place, and the undo runs
   * through the Yjs undo manager, which no unit test in this repository reaches.
   */
  test('asks before deleting a table, and restores it with Strg+Z', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('/tabelle');
    await page.getByTestId('slash-option-table').click();
    const tables = page.locator('.exocortex-editor table');
    await expect(tables).toHaveCount(1);
    await page.locator('.exocortex-editor table th, .exocortex-editor table td').first().click();
    await page.keyboard.type('Zelleninhalt');

    // Cancel leaves the document exactly as it was.
    await expect(page.getByTestId('table-toolbar')).toBeVisible();
    await page.getByTestId('table-delete').click();
    await expect(page.getByTestId('destructive-confirm')).toBeVisible();
    await page.getByTestId('destructive-cancel').click();
    await expect(page.getByTestId('destructive-confirm')).toBeHidden();
    await expect(tables).toHaveCount(1);

    // Confirming deletes it.
    await page.getByTestId('editor-surface').click();
    await page.locator('.exocortex-editor table th, .exocortex-editor table td').first().click();
    await page.getByTestId('table-delete').click();
    await page.getByTestId('destructive-confirm-button').click();
    await expect(tables).toHaveCount(0);

    // And the deletion is an ordinary undo step, content included. Before the
    // fix in `packages/editor/src/block-id.ts` this restored nothing at all.
    await page.getByTestId('editor-surface').click();
    await page.keyboard.press('Control+z');
    await expect(tables).toHaveCount(1);
    await expect(tables.first()).toContainText('Zelleninhalt');
  });

  test('inserts a mention through the @ menu', async ({ page }) => {
    await openEditor(page);

    await page.keyboard.type('Termin am @');
    await expect(page.getByTestId('mention-menu')).toBeVisible();
    await page.getByTestId('mention-option-date').first().click();

    await expect(page.locator('.exocortex-editor [data-mention-kind="date"]')).toHaveCount(1);
  });

  test('keeps the toolbar away when nothing is selected', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.type('Kein ausgewählter Text');
    await expect(page.getByTestId('selection-toolbar')).toBeHidden();
  });

  /**
   * One keystroke, one action (issue #81).
   *
   * Only a browser can show this. The shell listens on `window`, the editor
   * keymap runs first, and nothing in either file says the other exists -- so
   * three keys did both things at once and the code read as if it could not
   * happen. `Strg+B` formats and leaves the navigation alone; `Strg+E` and
   * `Strg+.` belong to the application and no longer format.
   */
  test('a shortcut in the editor does one thing, not two', async ({ page }) => {
    await openEditor(page);

    const sidebar = page.getByTestId('sidebar');
    const sidebarWasOpen = await sidebar.isVisible();

    await page.keyboard.type('Fett');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    // The toolbar appearing is the editor confirming it has the selection, so
    // the keystroke below cannot arrive before the editor is listening.
    await expect(page.getByTestId('selection-toolbar')).toBeVisible();
    await page.keyboard.press('Control+b');

    await expect(page.locator('.exocortex-editor strong')).toHaveText('Fett');
    expect(await sidebar.isVisible()).toBe(sidebarWasOpen);

    // Quick capture keeps Strg+E; the selection must not become inline code.
    await page.keyboard.press('Control+e');
    await expect(page.getByTestId('capture-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.exocortex-editor code')).toHaveCount(0);

    // The context panel keeps Strg+. ; the selection must not become superscript.
    const context = page.getByTestId('context-panel');
    const contextWasOpen = await context.isVisible();
    // On the text itself: the middle of the surface lies below it on a page
    // this short, and a click there opens the line after it (#303).
    await page.locator('.exocortex-editor strong').click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await expect(page.getByTestId('selection-toolbar')).toBeVisible();
    await page.keyboard.press('Control+.');

    await expect(context).toBeVisible({ visible: !contextWasOpen });
    await expect(page.locator('.exocortex-editor sup')).toHaveCount(0);
  });
});

/**
 * Issue #304 on a touch screen: nothing hovers there, so the bar shows while
 * the caret is in the block, which is what tapping into it does, and stays
 * while its own controls are tapped.
 */
test.describe('code block bar on a touch screen', () => {
  test.use({ hasTouch: true });

  test('shows while the caret is in the block and takes a tap', async ({ page }) => {
    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Touch ${Date.now().toString(36)}`);
    await page.getByTestId('editor-surface').click();
    await page.keyboard.type('Davor');
    await page.keyboard.press('Enter');
    await page.keyboard.type('``` ');
    await page.keyboard.type('echo eins');

    const bar = page.getByTestId('code-block-toolbar');
    const pre = page.locator('.exocortex-editor pre');
    await page.locator('.exocortex-editor p').first().tap();
    await expect(bar).toHaveCount(0);

    await pre.tap({ position: { x: 40, y: 44 } });
    await expect(bar).toBeVisible();
    await page.getByTestId('code-language-trigger').tap();
    await page.getByTestId('code-language-bash').tap();
    await expect(pre.locator('code')).toHaveClass(/language-bash/);
    await expect(bar).toBeVisible();
  });
});
