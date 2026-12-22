import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Locator, test } from '@playwright/test';

import { DESKTOP, NARROW, openFrame, openStyleguide } from './open';

/**
 * Screenshot baselines of the canonical examples (issue #127).
 *
 * A curated set, not the whole page: each shot is one visual statement with a
 * real risk of drifting (a shared control, a pattern several surfaces reuse, a
 * layout with its own breakpoint), and no two shots say the same thing. A
 * section added to the styleguide does not need a shot; one that carries a
 * decision somebody would be unhappy to lose does.
 *
 * Deterministic by construction: the page draws only local fixtures, its
 * timestamps are offsets that always read the same ("vor 3 Tagen"), presence
 * colours are hashed from fixed ids, animations and the caret are switched off
 * by the config, and every shot waits for hydration and the self-hosted fonts
 * (`open.ts`). A section is shot alone on the page and a phone frame as its
 * own page, so neither moves when something above it changes height (#205).
 *
 * A red shot is a difference to review, not a verdict. See
 * `scripts/test-styleguide.sh` for the update step and when it is allowed.
 */

/**
 * A phone frame is lazy and loads on its own clock: the first baselines caught
 * it empty on this host and full on the CI runner. A section shot therefore
 * loads every frame first, so the state is the same everywhere, and then hides
 * the frame's document; what is inside has its own shot below.
 */
const HIDE_FRAMES = join(__dirname, 'hide-frames.css');

/** Hides every section but the one marked `data-shot` (#205). */
const ISOLATE_SECTION = join(__dirname, 'isolate-section.css');

/** Marks the section a shot is of, for `isolate-section.css`. */
async function markShot(section: Locator): Promise<void> {
  await section.evaluate((element) => element.setAttribute('data-shot', ''));
}

/** What a loaded phone frame shows: the list-mode table or a settings row. */
const FRAME_READY = 'table, [data-testid^="setting-row-"]';

async function loadFrames(section: Locator): Promise<void> {
  const frames = section.locator('iframe');
  for (let index = 0; index < (await frames.count()); index += 1) {
    const frame = frames.nth(index);
    await frame.scrollIntoViewIfNeeded();
    await expect(frame.contentFrame().locator(FRAME_READY).first()).toBeVisible();
  }
}

/** How many diagrams a section draws; each arrives a moment after the page (#424). */
const DRAWINGS: Readonly<Record<string, number>> = { codeblock: 3 };

/** Shots of whole sections: the section is the unit the styleguide documents. */
const DESKTOP_SECTIONS = [
  // The swatches, so a token change is a visible, reviewed diff.
  'farben',
  'typografie',
  'fokus',
  'knoepfe',
  'formulare',
  'umschalter',
  'tabellen',
  'instrument',
  'zustaende',
  'markierte-bloecke',
  // The syntax colours (#317): every role of the --syntax-* tokens in one shot.
  'codeblock',
  'einstellungszeile',
  'seitenbaum',
  'seitengliederung',
  'workflow-knoten',
  'huelle',
] as const;

/** At phone width only what has its own breakpoint contract. */
const NARROW_SECTIONS = ['knoepfe', 'zustaende', 'huelle'] as const;

test.describe('styleguide screenshots, desktop', () => {
  for (const id of DESKTOP_SECTIONS) {
    test(`section ${id}`, async ({ page }) => {
      await openStyleguide(page, DESKTOP);
      const section = page.locator(`section#${id}`);
      await loadFrames(section);
      await expect(section.getByTestId('diagram')).toHaveCount(DRAWINGS[id] ?? 0);
      await markShot(section);
      await expect(section).toHaveScreenshot(`desktop-${id}.png`, {
        stylePath: [HIDE_FRAMES, ISOLATE_SECTION],
      });
    });
  }

  test('a focused field', async ({ page }) => {
    await openStyleguide(page, DESKTOP);
    const section = page.locator('section#fokus');
    await section.getByRole('button', { name: 'Knopf' }).focus();
    await page.keyboard.press('Tab');
    const field = section.getByRole('textbox', { name: 'Feld' });
    await expect(field).toBeFocused();
    // The ring is drawn outside the field, so the shot takes a margin around it.
    const box = await field.boundingBox();
    expect(box).not.toBeNull();
    const margin = 8;
    await expect(page).toHaveScreenshot('desktop-focus-field.png', {
      clip: {
        x: (box?.x ?? 0) - margin,
        y: (box?.y ?? 0) - margin,
        width: (box?.width ?? 0) + 2 * margin,
        height: (box?.height ?? 0) + 2 * margin,
      },
    });
  });

  test('an open dialog', async ({ page }) => {
    await openStyleguide(page, DESKTOP);
    await page.getByRole('button', { name: 'Dialog öffnen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Seite umbenennen' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveScreenshot('desktop-dialog.png');
  });

  test('an open menu', async ({ page }) => {
    await openStyleguide(page, DESKTOP);
    await page.getByRole('button', { name: 'Seitenaktionen' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveScreenshot('desktop-menu.png');
  });

  test('an open date picker', async ({ page }) => {
    // The calendar marks today, so the shot would change the day October
    // arrives. A fixed clock outside the month shown keeps it still.
    await page.clock.setFixedTime(new Date('2026-09-24T12:00:00+02:00'));
    await openStyleguide(page, DESKTOP);
    // Alone on the page: the calendar is placed at its button's sub-pixel
    // offset, which a section growing further up would change (issue #205).
    const button = page.getByRole('button', { name: /^Erinnern am:/ });
    await markShot(page.locator('main#exocortex-main > section').filter({ has: button }));
    // Not `addStyleTag`: it fails for any content security error the console
    // shows meanwhile, and the page's socket finds no API here to connect to.
    await page.locator('head').evaluate(
      (head, css) => {
        const style = head.ownerDocument.createElement('style');
        style.textContent = css;
        head.append(style);
      },
      readFileSync(ISOLATE_SECTION, 'utf8'),
    );
    await button.click();
    const popover = page.locator('[data-slot="popover-content"]');
    await expect(popover.getByRole('grid')).toBeVisible();
    await expect(popover).toHaveScreenshot('desktop-date-picker.png');
  });

  test('an open popover', async ({ page }) => {
    await openStyleguide(page, DESKTOP);
    await page.getByRole('button', { name: 'Link einfügen' }).click();
    const popover = page.locator('[data-slot="popover-content"]');
    await expect(popover).toBeVisible();
    await expect(popover).toHaveScreenshot('desktop-popover.png');
  });
});

test.describe('styleguide screenshots, phone width', () => {
  for (const id of NARROW_SECTIONS) {
    test(`section ${id}`, async ({ page }) => {
      await openStyleguide(page, NARROW);
      const section = page.locator(`section#${id}`);
      await loadFrames(section);
      await markShot(section);
      await expect(section).toHaveScreenshot(`narrow-${id}.png`, {
        stylePath: [HIDE_FRAMES, ISOLATE_SECTION],
      });
    });
  }

  test('a dialog, footer stacked', async ({ page }) => {
    await openStyleguide(page, NARROW);
    await page.getByRole('button', { name: 'Dialog öffnen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Seite umbenennen' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveScreenshot('narrow-dialog.png');
  });

  // The narrow tables and the settings form are drawn in phone-width frames,
  // because their breakpoints answer to the window. The shot opens the frame's
  // own page at the size of its window (the iframe's height and 390 px, each
  // less the 1 px border) rather than the iframe inside the long page: there
  // its offset moved with every section above it, and the text inside was
  // rasterised a shade differently each time (#205).
  const FRAME_WINDOW = {
    'tabelle-liste': { width: 388, height: 438 },
    einstellungen: { width: 388, height: 558 },
  } as const;
  for (const probe of ['tabelle-liste', 'einstellungen'] as const) {
    test(`frame ${probe}`, async ({ page }) => {
      await openFrame(page, `/design-system/rahmen/${probe}`, FRAME_WINDOW[probe]);
      await expect(page.locator(FRAME_READY).first()).toBeVisible();
      await expect(page).toHaveScreenshot(`narrow-frame-${probe}.png`);
    });
  }
});
