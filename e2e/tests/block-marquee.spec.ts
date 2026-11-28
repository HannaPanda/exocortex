import { expect, type Locator, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #270: a frame drawn in the margin beside the text selects the blocks
 * it touches as the editor's block selection.
 *
 * Which rows a frame touches and which selection they make is unit-tested in
 * `block-marquee.test.ts`. What only a browser proves: the press in the
 * margin becomes a visible frame, the rows are marked while it is drawn and
 * the document does not change, the release leaves a block selection that
 * Delete, copying, the toolbar's "Umwandeln" and `Strg+Umschalt+Pfeil` act on,
 * a click in the margin still only puts the caret there, Escape lets go, the
 * page scrolls along at its edge, and a finger never draws one. Every page is
 * deleted afterwards.
 */

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** The slice of the DOM library the checks use; the e2e project compiles without it. */
interface Browser {
  DataTransfer: new () => { getData: (type: string) => string };
  ClipboardEvent: new (type: string, init: Record<string, unknown>) => unknown;
  PointerEvent: new (type: string, init: Record<string, unknown>) => unknown;
  MouseEvent: new (type: string, init: Record<string, unknown>) => unknown;
  document: {
    querySelector: (selector: string) => unknown;
    elementFromPoint: (x: number, y: number) => unknown;
  };
}

/** What the page's editor instance answers about its state. */
interface EditorHandle {
  editor: {
    state: {
      selection: { toJSON: () => { type: string }; from: number; to: number };
      doc: { textBetween: (from: number, to: number, separator: string) => string };
    };
    getJSON: () => unknown;
  };
}

const MARKDOWN = [
  'Absatz eins',
  '',
  'Absatz zwei',
  '',
  'Absatz drei',
  '',
  'Absatz vier',
  '',
  'Absatz fünf',
  '',
  '- Punkt oben',
  '  - Punkt darunter',
  '- Punkt unten',
  '',
  ...Array.from({ length: 30 }, (_, index) => [`Zeile ${String(index + 1)}`, '']).flat(),
  'Letzter Absatz',
  '',
].join('\n');

const created: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  for (const id of created.splice(0)) {
    await request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

async function openPage(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Rahmenauswahl ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  created.push(id);
  const write = await page.request.post(`/api/documents/${id}/content`, {
    data: { markdown: MARKDOWN, mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(paragraph(page, 'Letzter Absatz')).toBeVisible({ timeout: 30_000 });
}

function paragraph(page: Page, text: string): Locator {
  return page.locator('.exocortex-editor-canvas p', { hasText: new RegExp(`^${text}$`) });
}

function frame(page: Page): Locator {
  return page.getByTestId('block-marquee');
}

function marked(page: Page): Locator {
  return page.locator('.exocortex-editor-canvas [data-marquee-hit]');
}

function selectedBlocks(page: Page): Locator {
  return page.locator('.exocortex-editor-canvas .ProseMirror-selectednoderange');
}

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

async function box(locator: Locator): Promise<Box> {
  const measured = await locator.boundingBox();
  if (measured === null) throw new Error('not laid out');
  return measured;
}

/** The kind of the editor's selection and the text it covers. */
async function selection(page: Page): Promise<{ type: string; text: string }> {
  return page.locator('.ProseMirror.exocortex-editor-canvas').evaluate((element) => {
    const { editor } = element as unknown as EditorHandle;
    const { selection: current, doc } = editor.state;
    return { type: current.toJSON().type, text: doc.textBetween(current.from, current.to, '|') };
  });
}

async function documentJson(page: Page): Promise<string> {
  return page
    .locator('.ProseMirror.exocortex-editor-canvas')
    .evaluate((element) => JSON.stringify((element as unknown as EditorHandle).editor.getJSON()));
}

/**
 * Presses at (`x`, `from`) and drags to `to` in small steps, holding the
 * button. A pause first, so the press is never counted as a double click.
 */
async function drawFrom(page: Page, x: number, from: number, to: number): Promise<void> {
  await page.waitForTimeout(600);
  await page.mouse.move(x, from);
  await page.mouse.down();
  const steps = 8;
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x + step, from + ((to - from) * step) / steps);
  }
}

/** Left of the text column, in the lane beside the text the handle leaves free. */
async function leftMargin(page: Page): Promise<number> {
  return (await box(paragraph(page, 'Absatz eins'))).x - 8;
}

test.describe('a frame drawn in the margin', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('marks the rows it touches, changes nothing, and leaves a block selection', async ({
    page,
  }) => {
    await openPage(page);
    const before = await documentJson(page);
    const x = await leftMargin(page);
    const two = await box(paragraph(page, 'Absatz zwei'));
    const four = await box(paragraph(page, 'Absatz vier'));

    await drawFrom(page, x, two.y + 2, four.y + four.height / 2);
    await expect(frame(page)).toBeVisible();
    await expect(marked(page)).toHaveText(['Absatz zwei', 'Absatz drei', 'Absatz vier']);
    // Marking is not editing, and the handle does not show over the frame.
    expect(await documentJson(page)).toBe(before);
    await expect(page.getByTestId('block-handle')).toBeHidden();

    await page.mouse.up();
    await expect(frame(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await expect(selectedBlocks(page)).toHaveText(['Absatz zwei', 'Absatz drei', 'Absatz vier']);
    expect(await selection(page)).toEqual({
      type: 'nodeRange',
      text: 'Absatz zwei|Absatz drei|Absatz vier',
    });
    expect(await documentJson(page)).toBe(before);

    // Delete takes exactly those blocks, and Strg+Z brings them back.
    await page.keyboard.press('Delete');
    await expect(paragraph(page, 'Absatz drei')).toHaveCount(0);
    await expect(paragraph(page, 'Absatz eins')).toBeVisible();
    await expect(paragraph(page, 'Absatz fünf')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(paragraph(page, 'Absatz drei')).toBeVisible();
  });

  test('draws from the right margin too, upwards, and takes a list point with its sub-points', async ({
    page,
  }) => {
    await openPage(page);
    const five = await box(paragraph(page, 'Absatz fünf'));
    const right = five.x + five.width + 24;
    const top = await box(paragraph(page, 'Punkt oben'));

    // Upwards from the first point of the list to the paragraph above it:
    // the paragraph and the list are the level the two share.
    await drawFrom(page, right, top.y + top.height / 2, five.y + 2);
    await expect(marked(page)).toHaveCount(2);
    await page.mouse.up();
    expect((await selection(page)).text).toBe('Absatz fünf|Punkt oben|Punkt darunter|Punkt unten');

    // A frame beside the first point alone takes the point and what hangs under it.
    await drawFrom(page, right, top.y + 2, top.y + top.height - 2);
    await page.mouse.up();
    expect(await selection(page)).toEqual({
      type: 'nodeRange',
      text: 'Punkt oben|Punkt darunter',
    });
  });

  test('is copied, converted and moved like any block selection', async ({ page }) => {
    await openPage(page);
    const x = await leftMargin(page);
    const one = await box(paragraph(page, 'Absatz eins'));
    const two = await box(paragraph(page, 'Absatz zwei'));
    await drawFrom(page, x, one.y + 2, two.y + 2);
    await page.mouse.up();
    await expect(selectedBlocks(page)).toHaveCount(2);

    const editor = page.locator('.ProseMirror.exocortex-editor-canvas');
    const copied = await editor.evaluate((element) => {
      const browser = globalThis as unknown as Browser;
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
    expect(copied).toContain('Absatz eins');
    expect(copied).toContain('Absatz zwei');
    expect(copied).not.toContain('Absatz drei');

    // Strg+Umschalt+Pfeil moves the run as one and keeps it selected.
    await page.keyboard.press('ControlOrMeta+Shift+ArrowDown');
    await expect(page.locator('.exocortex-editor-canvas > p').first()).toHaveText('Absatz drei');
    await expect(selectedBlocks(page)).toHaveText(['Absatz eins', 'Absatz zwei']);

    // The selection toolbar converts both blocks.
    await page.getByTestId('turn-into-trigger').click();
    await page.getByTestId('turn-into-heading-2').click();
    await expect(page.locator('.exocortex-editor-canvas h2')).toHaveText([
      /Absatz eins/,
      /Absatz zwei/,
    ]);
    await expect(page.locator('.exocortex-editor-canvas > p').first()).toHaveText('Absatz drei');
  });

  test('a click in the margin still puts the caret beside it, and Escape lets go', async ({
    page,
  }) => {
    await openPage(page);
    const x = await leftMargin(page);
    const three = await box(paragraph(page, 'Absatz drei'));
    await page.mouse.click(x, three.y + three.height / 2);
    await expect(frame(page)).toHaveCount(0);
    expect(await selection(page)).toEqual({ type: 'text', text: '' });
    await page.keyboard.type('Neu ');
    await expect(paragraph(page, 'Neu Absatz drei')).toBeVisible();

    const before = await selection(page);
    const five = await box(paragraph(page, 'Absatz fünf'));
    await drawFrom(page, x, three.y + 2, five.y + 2);
    await expect(marked(page)).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(frame(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await selection(page)).toEqual(before);
  });

  test('scrolls the page along at its bottom edge', async ({ page }) => {
    await openPage(page);
    const x = await leftMargin(page);
    const scroller = page.locator('.exocortex-page-scroll').first();
    const area = await box(scroller);
    const two = await box(paragraph(page, 'Absatz zwei'));
    await drawFrom(page, x, two.y + 2, area.y + area.height - 6);
    await expect
      .poll(async () => scroller.evaluate((element) => element.scrollTop), { timeout: 10_000 })
      .toBeGreaterThan(200);
    await page.mouse.up();
    const { text } = await selection(page);
    expect(text.startsWith('Absatz zwei|')).toBe(true);
    expect(text.split('|').length).toBeGreaterThan(10);
  });
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a finger in the margin never draws a frame', async ({ page }) => {
    await openPage(page);
    const two = await box(paragraph(page, 'Absatz zwei'));
    const x = Math.max(2, two.x - 6);
    const before = await documentJson(page);
    const prevented = await page.evaluate(
      ({ left, top }) => {
        const browser = globalThis as unknown as Browser;
        const target = browser.document.elementFromPoint(left, top) as EventTarget;
        const init = { bubbles: true, cancelable: true, clientX: left, clientY: top, button: 0 };
        target.dispatchEvent(
          new browser.PointerEvent('pointerdown', { ...init, pointerType: 'touch' }) as Event,
        );
        const press = new browser.MouseEvent('mousedown', { ...init, detail: 1 }) as Event;
        target.dispatchEvent(press);
        target.dispatchEvent(
          new browser.MouseEvent('mousemove', { ...init, clientY: top + 80 }) as Event,
        );
        target.dispatchEvent(new browser.MouseEvent('mouseup', init) as Event);
        return press.defaultPrevented;
      },
      { left: x, top: two.y + 2 },
    );
    expect(prevented).toBe(false);
    await expect(frame(page)).toHaveCount(0);
    expect(await documentJson(page)).toBe(before);
  });
});
