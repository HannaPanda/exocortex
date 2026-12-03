import { expect, type Page, test } from '@playwright/test';

import { requireSeedCredentials, waitForCollaboration, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Issue #344: switching a long page between "Schmal" and "Breit" keeps the
 * reader's place. The page rewraps by hundreds of lines; before the fix the
 * caret's margin line (#238), hidden while the palette had the focus, stayed
 * at the place its block had in the old width and kept the scroll area as
 * long as before, so the reader stood in empty space behind the end and
 * "Zum Seitenende" led there again. The rule for which place is kept is
 * unit-tested in `reading-point.test.ts`.
 */

test.use({ storageState: storageStatePath('johanna'), viewport: { width: 1600, height: 900 } });

test.beforeAll(() => {
  requireSeedCredentials();
});

const created: string[] = [];

test.afterEach(async ({ page, baseURL }) => {
  for (const id of created.splice(0)) {
    await page.request.delete(`/api/documents/${id}`, { headers: { origin: baseURL as string } });
  }
});

const SECTIONS = 30;

/** Long paragraphs, which rewrap, and wide code blocks, which do not. */
function markdown(): string {
  const code = Array.from(
    { length: 6 },
    () => 'const value = compute(argumentOne, argumentTwo, argumentThree, argumentFour);',
  ).join('\n');
  const sentence = 'Ein Satz, der die Zeile füllt und bei schmaler Breite öfter umbricht. ';
  const parts: string[] = [];
  for (let index = 1; index <= SECTIONS; index += 1) {
    parts.push(`## Abschnitt ${String(index)}`);
    parts.push(`Absatz ${String(index)}: ${sentence.repeat(7)}`);
    parts.push('```ts\n' + code + '\n```');
  }
  return `${parts.join('\n\n')}\n`;
}

async function openPage(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, {
    data: { title: `Seitenbreite ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  created.push(id);
  const write = await page.request.post(`/api/documents/${id}/content`, {
    data: { markdown: markdown(), mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${id}`);
  await waitForCollaboration(page);
  await expect(
    page.locator('.exocortex-editor p', { hasText: `Absatz ${String(SECTIONS)}:` }),
  ).toBeVisible({ timeout: 30_000 });
}

/** "Layout ändern → Breit" through the palette, which takes the focus meanwhile. */
async function switchWidth(page: Page, label: 'Schmal' | 'Breit'): Promise<void> {
  const layout = label === 'Schmal' ? 'narrow' : 'wide';
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Layout ändern');
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: new RegExp(`^${label}`) }).click();
  await expect(page.locator('.exocortex-page')).toHaveAttribute('data-layout', layout);
}

/** The little of the DOM the checks read; the e2e project has no DOM types. */
interface Box {
  readonly top: number;
  readonly bottom: number;
}

interface Elementish {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly textContent: string | null;
  readonly lastElementChild: Elementish | null;
  getBoundingClientRect(): Box;
  querySelector(selector: string): Elementish | null;
  querySelectorAll(selector: string): ArrayLike<Elementish>;
}

interface Place {
  /** How far the page could still scroll down. */
  below: number;
  /** How much longer the scroll area is than the page box in it. */
  excess: number;
  /** Where the last block ends, from the top of the visible area. */
  lastBottom: number;
  visibleHeight: number;
}

function place(page: Page): Promise<Place> {
  return page.locator('.exocortex-page-scroll').evaluate((element) => {
    const scroller = element as unknown as Elementish;
    const box = scroller.getBoundingClientRect();
    const pageBox = scroller.querySelector('.exocortex-page');
    const last = scroller.querySelector('.ProseMirror')?.lastElementChild;
    if (pageBox === null || last === null || last === undefined) throw new Error('no page');
    return {
      below: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      excess:
        scroller.scrollHeight -
        (pageBox.getBoundingClientRect().bottom - box.top + scroller.scrollTop),
      lastBottom: last.getBoundingClientRect().bottom - box.top,
      visibleHeight: scroller.clientHeight,
    };
  });
}

/** Where a block holding `text` starts, from the top of the visible area. */
function topOf(page: Page, text: string): Promise<number> {
  return page.locator('.exocortex-page-scroll').evaluate((element, needle) => {
    const scroller = element as unknown as Elementish;
    // Inline: a function passed to `evaluate` runs in the page and sees nothing of this file.
    const block = Array.from(scroller.querySelectorAll('.ProseMirror h2, .ProseMirror p')).find(
      (candidate) => candidate.textContent?.startsWith(needle) === true,
    );
    if (block === undefined) throw new Error(`no block ${needle}`);
    return block.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, text);
}

async function expectAtTheEnd(page: Page): Promise<void> {
  await expect.poll(async () => (await place(page)).below, { timeout: 5_000 }).toBeLessThan(3);
  const now = await place(page);
  // Nothing past the page box keeps the scroll area long ...
  expect(now.excess).toBeLessThan(3);
  // ... and the last block is on the screen, not far above it.
  expect(now.lastBottom).toBeGreaterThan(0);
  expect(now.lastBottom).toBeLessThanOrEqual(now.visibleHeight);
}

test.describe('switching the page width', () => {
  test('from the end of the page, narrow to wide to narrow, stays at the end', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('page-jump-end').click();
    await expectAtTheEnd(page);

    await switchWidth(page, 'Breit');
    await expectAtTheEnd(page);
    // "Zum Seitenende" has nowhere further to go.
    await expect(page.getByTestId('page-jump-end')).toHaveCount(0);

    await switchWidth(page, 'Schmal');
    await expectAtTheEnd(page);
    await switchWidth(page, 'Breit');
    await expectAtTheEnd(page);
    await switchWidth(page, 'Schmal');
  });

  test('keeps the block at the top edge in place', async ({ page }) => {
    await openPage(page);
    await page.locator('.exocortex-page-scroll').evaluate((element, needle) => {
      const scroller = element as unknown as Elementish;
      const heading = Array.from(scroller.querySelectorAll('.ProseMirror h2')).find(
        (candidate) => candidate.textContent?.startsWith(needle) === true,
      );
      if (heading === undefined) throw new Error(`no heading ${needle}`);
      scroller.scrollTop +=
        heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }, 'Abschnitt 15');
    await expect.poll(() => topOf(page, 'Abschnitt 15')).toBeLessThan(2);

    await switchWidth(page, 'Breit');
    await expect.poll(async () => Math.abs(await topOf(page, 'Abschnitt 15'))).toBeLessThan(3);
    await switchWidth(page, 'Schmal');
    await expect.poll(async () => Math.abs(await topOf(page, 'Abschnitt 15'))).toBeLessThan(3);
  });

  test('keeps the caret where it was on the screen', async ({ page }) => {
    await openPage(page);
    const paragraph = page.locator('.exocortex-editor p', { hasText: 'Absatz 15:' });
    await paragraph.scrollIntoViewIfNeeded();
    await paragraph.click({ position: { x: 20, y: 8 } });
    const before = await topOf(page, 'Absatz 15:');

    await switchWidth(page, 'Breit');
    await expect
      .poll(async () => Math.abs((await topOf(page, 'Absatz 15:')) - before))
      .toBeLessThan(3);
    await switchWidth(page, 'Schmal');
    await expect
      .poll(async () => Math.abs((await topOf(page, 'Absatz 15:')) - before))
      .toBeLessThan(3);
  });

  test('with the outline pinned, from the end of the page', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('page-outline-rail').click();
    await page.getByTestId('page-outline-pin').click();
    await expect(page.getByTestId('page-outline-pinned')).toBeVisible();
    try {
      await page.getByTestId('page-jump-end').click();
      await expectAtTheEnd(page);
      await switchWidth(page, 'Breit');
      await expectAtTheEnd(page);
      await switchWidth(page, 'Schmal');
      await expectAtTheEnd(page);
    } finally {
      await page.getByTestId('page-outline-pin').click();
      await expect(page.getByTestId('page-outline-pinned')).toHaveCount(0);
    }
  });
});
