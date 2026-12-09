import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { expect, test } from '@playwright/test';

import { createPage, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/** A plain one-colour PNG of the given size, written here rather than checked in. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([40, 110, 160], 1 + x * 3);
  const rows = Array.from({ length: height }, () => row);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The menu at a selected picture (issue #291): size, frame, caption and
 * the text alternative (#368) are set from it, drawn at once, kept after a reload, and the menu is reachable
 * with Tab and left with Escape.
 */
test.describe('image menu', () => {
  test('sets size, frame, caption and text alternative of a picture', async ({ page }) => {
    const path = join(mkdtempSync(join(tmpdir(), 'exo-image-')), 'grundriss.png');
    writeFileSync(path, png(1200, 600));

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Bildmenü ${Date.now().toString(36)}`);
    const surface = page.getByTestId('editor-surface');
    await expect(surface).toBeVisible();
    await surface.click();
    await page.keyboard.type('Oben');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/bild');
    await expect(page.getByTestId('slash-option-image')).toBeVisible();
    await page.getByTestId('slash-option-image').click();
    await page.setInputFiles('[data-testid="block-file-input"]', path);

    const figure = surface.locator('figure[data-image]');
    const picture = figure.locator('img[data-zoomable]');
    await expect(picture).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => picture.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

    // Away and back: a click on the picture selects it and shows the menu.
    await surface.focus();
    await page.keyboard.press('ArrowUp');
    const menu = page.getByTestId('image-menu');
    await expect(menu).toBeHidden();
    await picture.click();
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);
    await expect(menu).toBeVisible();
    await expect(page.getByTestId('image-size-original')).toHaveAttribute('aria-pressed', 'true');

    // Small is a third of the column.
    const columnWidth = await surface.evaluate((element) => element.clientWidth);
    await page.getByTestId('image-size-small').click();
    await expect(figure).toHaveAttribute('data-size', 'small');
    await expect(page.getByTestId('image-size-small')).toHaveAttribute('aria-pressed', 'true');
    const smallWidth = (await figure.boundingBox())?.width ?? 0;
    expect(smallWidth).toBeLessThan(columnWidth * 0.5);

    // The frame, on and visible.
    await page.getByTestId('image-border').click();
    await expect(figure).toHaveAttribute('data-border', '');
    await expect
      .poll(() =>
        picture.evaluate((img) => {
          // The e2e project has no DOM library: the browser's globals are typed here.
          const browser = globalThis as unknown as {
            getComputedStyle: (target: unknown) => { borderTopWidth: string };
          };
          return browser.getComputedStyle(img).borderTopWidth;
        }),
      )
      .toBe('1px');

    // The caption is written while it is typed, and Enter goes back to the picture.
    const caption = page.getByTestId('image-caption-input');
    await caption.click();
    await caption.fill('Abb. 1: Grundriss');
    await expect(figure.locator('figcaption')).toHaveText('Abb. 1: Grundriss');
    await caption.press('Enter');
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);

    // The text alternative (issue #368): a picture from the slash menu has
    // none yet and is drawn as decoration, never without `alt`; a typed one
    // is written at once, emptied it is decoration again, Enter goes back.
    const alt = page.getByTestId('image-alt-input');
    await expect(alt).toHaveValue('');
    await expect(picture).toHaveAttribute('alt', '');
    await alt.click();
    await alt.fill('Grundriss');
    await expect(picture).toHaveAttribute('alt', 'Grundriss');
    await alt.fill('');
    await expect(picture).toHaveAttribute('alt', '');
    await alt.fill('Grundriss des Erdgeschosses');
    await expect(picture).toHaveAttribute('alt', 'Grundriss des Erdgeschosses');
    await alt.press('Enter');
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);

    // From the keyboard: Tab goes into the menu, Escape back to the picture.
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('image-size-small')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(surface).toBeFocused();
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);

    // It is stored: after a reload the picture keeps all three.
    await page.waitForTimeout(1500);
    await page.reload();
    const reloaded = page.getByTestId('editor-surface').locator('figure[data-image]');
    await expect(reloaded).toHaveAttribute('data-size', 'small', { timeout: 30_000 });
    await expect(reloaded).toHaveAttribute('data-border', '');
    await expect(reloaded.locator('figcaption')).toHaveText('Abb. 1: Grundriss');
    await expect(reloaded.locator('img')).toHaveAttribute('alt', 'Grundriss des Erdgeschosses');
  });

  /**
   * Crop and turn (issue #311): the edit becomes a new attachment, the page
   * shows it, Strg+Z brings the original back, and the result is stored.
   */
  test('crops and turns a picture into a new file, and Strg+Z takes it back', async ({ page }) => {
    const path = join(mkdtempSync(join(tmpdir(), 'exo-image-')), 'quer.png');
    writeFileSync(path, png(1200, 600));

    await page.goto('/arbeitsbereich');
    await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
    await createPage(page, `Bild bearbeiten ${Date.now().toString(36)}`);
    const surface = page.getByTestId('editor-surface');
    await expect(surface).toBeVisible();
    await surface.click();
    await page.keyboard.type('Oben');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/bild');
    await expect(page.getByTestId('slash-option-image')).toBeVisible();
    await page.getByTestId('slash-option-image').click();
    await page.setInputFiles('[data-testid="block-file-input"]', path);

    const figure = surface.locator('figure[data-image]');
    const picture = figure.locator('img[data-zoomable]');
    await expect(picture).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => picture.evaluate((img) => img.naturalWidth)).toBe(1200);
    const original = await picture.getAttribute('src');

    // The upload leaves the picture selected, where a click opens the
    // lightbox: away to the line above and back, as a person would.
    await surface.focus();
    await page.keyboard.press('ArrowUp');
    await picture.click();
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);
    await page.getByTestId('image-edit').click();
    const dialog = page.getByTestId('image-edit-dialog');
    await expect(dialog).toBeVisible();
    const preview = dialog.getByTestId('image-edit-preview');
    await expect.poll(() => preview.evaluate((canvas) => canvas.width)).toBe(1200);

    // A turn to the right makes it upright, and the frame follows.
    await dialog.getByTestId('image-edit-rotate-right').click();
    await expect.poll(() => preview.evaluate((canvas) => canvas.width)).toBe(600);

    // Ten steps narrower from the keyboard: 90 per cent of the width.
    const crop = dialog.getByTestId('image-edit-crop');
    await crop.focus();
    for (let step = 0; step < 10; step += 1) await page.keyboard.press('Shift+ArrowLeft');
    await dialog.getByTestId('image-edit-apply').click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });

    await expect(picture).not.toHaveAttribute('src', original ?? '');
    const edited = await picture.getAttribute('src');
    expect(edited).toMatch(/^\/api\/attachments\/[A-Za-z0-9_-]+\/download$/);
    await expect.poll(() => picture.evaluate((img) => img.naturalWidth)).toBe(540);
    expect(await picture.evaluate((img) => img.naturalHeight)).toBe(1200);

    // The original is untouched and comes back with Strg+Z.
    await surface.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(picture).toHaveAttribute('src', original ?? '');
    await expect.poll(() => picture.evaluate((img) => img.naturalWidth)).toBe(1200);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(picture).toHaveAttribute('src', edited ?? '');

    await page.waitForTimeout(1500);
    await page.reload();
    const reloaded = page.getByTestId('editor-surface').locator('figure[data-image] img');
    await expect(reloaded).toHaveAttribute('src', edited ?? '', { timeout: 30_000 });
  });
});
