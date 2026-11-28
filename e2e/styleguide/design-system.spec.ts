import { expect, test } from '@playwright/test';

/**
 * The styleguide at /design-system (issue #125).
 *
 * Public, so no stored session: the page must work for somebody who has never
 * signed in. That is also why it runs in the styleguide gate (#127) against a
 * bare `next start` rather than in the deployment suite. What these tests hold
 * is the contract the screenshots and the axe scan build on -- it hydrates,
 * every section the navigation promises exists, a deep link lands, and the
 * components on it are the live ones rather than pictures.
 */

/** As much of the browser as the overflow check touches; e2e compiles without the DOM lib. */
interface BrowserDocument {
  document: { documentElement: { scrollWidth: number; clientWidth: number } };
}

test.describe('design system', () => {
  test('renders without a session and without an uncaught error', async ({ page }) => {
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(`${error.name}: ${error.message}`));

    await page.goto('/design-system');
    await expect(page.getByRole('heading', { level: 1, name: 'Designsystem' })).toBeVisible();
    await expect(page).toHaveURL(/\/design-system$/);
    expect(failures).toEqual([]);
  });

  test('has a section for every entry in its navigation', async ({ page }) => {
    await page.goto('/design-system');
    const navigation = page.getByRole('navigation', { name: 'Designsystem' });
    const links = navigation.getByRole('link');
    const hrefs = await links.evaluateAll((anchors) =>
      anchors.map((anchor) => anchor.getAttribute('href')),
    );
    expect(hrefs.length).toBeGreaterThan(10);
    for (const href of hrefs) {
      expect(href).toMatch(/^#/);
      await expect(page.locator(`section${href ?? ''}`)).toHaveCount(1);
    }
  });

  test('shows the tokens the stylesheet declares', async ({ page }) => {
    await page.goto('/design-system#farben');
    const colours = page.locator('section#farben');
    await expect(colours.getByText('--primary', { exact: true })).toBeVisible();
    await expect(colours.getByText('oklch(0.796 0.155 72)', { exact: true }).first()).toBeVisible();
  });

  test('opens a real dialog with the safe answer first', async ({ page }) => {
    await page.goto('/design-system#dialoge');
    await page.getByRole('button', { name: 'Dialog öffnen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Seite umbenennen' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('offers the sections as a jump list at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/design-system');
    await expect(page.getByRole('navigation', { name: 'Designsystem' })).toBeHidden();
    await page.getByRole('combobox', { name: 'Zu Abschnitt springen' }).click();
    await page.getByRole('option', { name: 'Tabellen', exact: true }).click();
    await expect(page).toHaveURL(/#tabellen$/);
    // Nothing on the page may push it wider than the phone.
    const overflow = await page.evaluate(() => {
      const root = (globalThis as unknown as BrowserDocument).document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('finds a time zone by typing and keeps an unknown one marked', async ({ page }) => {
    await page.goto('/design-system#feld-zeitzone');
    const empty = page.getByRole('combobox', { name: 'Zeitzone, leer' });
    await empty.fill('new york');
    await expect(page.getByRole('option', { name: /America\/New_York/ })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(empty).toHaveValue('America/New_York');

    // A click into a filled field selects it, so typing searches afresh.
    const filled = page.getByRole('combobox', { name: 'Zeitzone', exact: true });
    await filled.click();
    await page.keyboard.type('mitteleur');
    await expect(filled).toHaveValue('mitteleur');
    await expect(page.getByRole('option', { name: /Europe\/Paris/ })).toBeVisible();
    await page.keyboard.press('Escape');

    const unknown = page.getByRole('combobox', { name: 'Zeitzone, unbekannt gespeichert' });
    await expect(unknown).toHaveAttribute('aria-invalid', 'true');
    await expect(
      page.getByText('„Mars/Olympus“ ist keine bekannte Zeitzone', { exact: false }),
    ).toBeVisible();
  });

  test('walks the sample page tree with the arrow keys', async ({ page }) => {
    await page.goto('/design-system#seitenbaum');
    const tree = page.getByRole('tree', { name: 'Beispielseiten' });
    const first = tree.getByRole('treeitem', { name: 'Projekte' });
    await first.focus();
    await page.keyboard.press('ArrowDown');
    await expect(tree.getByRole('treeitem', { name: 'Dissertation' })).toBeFocused();
    await page.keyboard.press('End');
    await expect(tree.getByRole('treeitem', { name: 'Leseliste' })).toBeFocused();
    // Enter opens the page, which here means selecting it: no link leaves the styleguide.
    await page.keyboard.press('Enter');
    await expect(tree.getByRole('treeitem', { name: 'Leseliste' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(/\/design-system#seitenbaum$/);
  });

  test('reaches a tree row menu without a right click', async ({ page }) => {
    await page.goto('/design-system#seitenbaum');
    const tree = page.getByRole('tree', { name: 'Beispielseiten' });
    await tree.getByRole('button', { name: 'Aktionen für „Leseliste“' }).click();
    await expect(page.getByRole('menuitem', { name: 'Symbol ändern …' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Symbol ändern …' })).toBeHidden();
  });

  test('turns the shell panels into sheets at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/design-system#huelle');
    const shell = page.locator('section#huelle');
    await expect(shell.getByRole('heading', { name: 'Schmale Hülle' })).toBeVisible();
    await shell.getByRole('button', { name: 'Navigation ein- oder ausblenden' }).click();
    const sheet = page.getByRole('dialog', { name: 'Navigation' });
    await expect(sheet.getByRole('tree', { name: 'Seiten im Beispiel' })).toBeVisible();
  });
});

/**
 * The decisions of 2026-09-24 (P9, P11, P12, P13, issue #126), checked where
 * they now live: the canonical sections, drawn by the product's own
 * components. A phone-width frame must really have a phone-width window.
 */
test.describe('design system decisions', () => {
  test('marks editor blocks without a left accent border', async ({ page }) => {
    await page.goto('/design-system#markierte-bloecke');
    const section = page.locator('section#markierte-bloecke');
    const commented = section.locator('.exocortex-commented');
    await expect(commented).toHaveCSS('border-left-width', '0px');
    await expect(commented.locator('.exocortex-comment-count')).toContainText('2');
    await expect(section.locator('.exocortex-transclusion')).toHaveCSS('border-left-width', '1px');
    // The caret's block (#238): a line apart from the text, not a border on it.
    const active = section.locator('.exocortex-active-block-marker');
    await expect(active).toHaveCSS('width', '2px');
    await expect(active).toHaveCSS('opacity', '1');
    const gap = await active.evaluate((line) => {
      const text = line.nextElementSibling?.getBoundingClientRect();
      return text === undefined ? null : text.left - line.getBoundingClientRect().right;
    });
    expect(gap).toBe(20);
    // A block selection (#270): a field, not an edge, and a frame of one line.
    const selected = section.locator('#block-auswahl .ProseMirror-selectednoderange').first();
    await expect(selected).toHaveCSS('border-left-width', '0px');
    await expect(selected).toHaveCSS('box-shadow', /inset/);
    await expect(section.locator('.exocortex-block-marquee')).toHaveCSS('border-top-width', '1px');
  });

  test('draws one focus ring and no outline', async ({ page }) => {
    await page.goto('/design-system#fokus');
    const section = page.locator('section#fokus');
    await section.getByRole('button', { name: 'Knopf' }).focus();
    await page.keyboard.press('Tab');
    const field = section.getByRole('textbox', { name: 'Feld' });
    await expect(field).toBeFocused();
    await expect(field).toHaveCSS('outline-style', 'none');
    await expect(field).not.toHaveCSS('box-shadow', 'none');

    // A link has no ring of its own; the base layer gives it the same one.
    const link = section.getByRole('link', { name: 'Ein Link' });
    await link.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'none');
    await expect(link).not.toHaveCSS('box-shadow', 'none');
  });

  test('takes a select as the way out of an empty state', async ({ page }) => {
    await page.goto('/design-system#zustand-leer');
    const section = page.locator('section#zustaende');
    await expect(section.getByText('Noch nicht gruppiert')).toBeVisible();
    await expect(section.getByRole('combobox', { name: 'Gruppieren nach' })).toBeVisible();
  });

  test('turns a table into a list and keeps settings inside a phone', async ({ page }) => {
    await page.goto('/design-system#tabelle-schmal');
    const frame = page.locator('[data-testid="ds-frame-tabelle-liste"]');
    const width = await frame.evaluate(
      (element) =>
        (element as unknown as { contentWindow: { innerWidth: number } }).contentWindow.innerWidth,
    );
    expect(width).toBeLessThanOrEqual(390);
    expect(width).toBeGreaterThan(370);

    const list = page.frameLocator('[data-testid="ds-frame-tabelle-liste"]');
    await expect(list.getByRole('columnheader', { name: 'Rechte' })).toBeHidden();
    await expect(list.getByRole('button', { name: /zurückziehen$/ })).toHaveCount(3);
    // The action shares the first line with the name instead of sitting off-screen.
    const scrolls = await list
      .locator('[data-slot="table-container"]')
      .evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(scrolls).toBe(false);

    await page.goto('/design-system#einstellungszeile-schmal');
    const settings = page.frameLocator('[data-testid="ds-frame-einstellungen"]');
    await expect(settings.getByText(/Nicht gespeichert\./)).toBeVisible();
    const row = settings.getByTestId('setting-row-ai.enabled');
    const label = await row.locator('label').first().boundingBox();
    const toggle = await row.getByRole('switch').boundingBox();
    expect(label).not.toBeNull();
    expect(toggle).not.toBeNull();
    // On the label's line, not under it.
    expect(Math.abs((toggle?.y ?? 0) - (label?.y ?? 0))).toBeLessThan(16);
  });

  test('edits a duration in units and an hour as a time', async ({ page }) => {
    await page.goto('/design-system#einstellungszeile-dauer');
    const row = page.getByTestId('setting-row-workflows.maxLifetimeSeconds');
    const amount = row.getByRole('textbox');
    // 604800 seconds, stored and shown as seven days.
    await expect(amount).toHaveValue('7');
    await expect(row.getByTestId('setting-workflows-maxLifetimeSeconds-unit')).toHaveText('Tage');
    await expect(row.getByText('Zulässig: 1 Minute bis 30 Tage.')).toBeVisible();

    // A decimal comma is a decimal, and 1,5 hours are a whole number of seconds.
    await row.getByTestId('setting-workflows-maxLifetimeSeconds-unit').click();
    await page.getByRole('option', { name: 'Stunden' }).click();
    await amount.fill('1,5');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');

    // Between two seconds, and past the bound: both refused, never rounded.
    await amount.fill('0,0001');
    await expect(row.getByText(/keine Dauer, die sich genau speichern lässt/)).toBeVisible();
    await amount.fill('1000');
    await expect(row.getByText(/Zulässig: 1 Minute bis 30 Tage\. Gespeichert/)).toBeVisible();

    const hour = page.getByTestId('setting-row-notifications.digestHour');
    await expect(hour.getByRole('combobox')).toHaveText('07:00');
  });

  test('edits money in dollars and keeps the micro-dollars exact (#167)', async ({ page }) => {
    await page.goto('/design-system#einstellungszeile-geld');
    const row = page.getByTestId('setting-row-workflows.budgetMicroUsdPerRun');
    const amount = row.getByRole('textbox');
    // 2000000 micro-dollars, shown as two dollars in German.
    await expect(amount).toHaveValue('2,00');
    await expect(row.getByText(/Zulässig: 0,001\s\$ bis 100,00\s\$\./)).toBeVisible();

    // A comma and a point are both decimals.
    await amount.fill('0,05');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');
    await amount.fill('2.50');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');

    // Finer than a micro-dollar, and past the bound: both refused, never rounded.
    await amount.fill('0,0000001');
    await expect(row.getByText(/kein Betrag in US-Dollar/)).toBeVisible();
    await amount.fill('1000');
    await expect(row.getByText(/bis 100,00\s\$\. Gespeichert/)).toBeVisible();
  });

  test('names what a count counts, beside the field and in its description (#203)', async ({
    page,
  }) => {
    await page.goto('/design-system#einstellungszeile-einheit');
    const chars = page.getByTestId('setting-row-agents.oversizedPageChars');
    const field = chars.getByRole('spinbutton');
    // Stored as it is shown: the unit changes nothing about the value.
    await expect(field).toHaveValue('50000');
    await expect(chars.getByText('Zeichen', { exact: true })).toBeVisible();
    // A screen reader hears the unit with the range, grouped the reader's way.
    await expect(field).toHaveAccessibleDescription(
      /Zulässig: 1\.000 Zeichen bis 5\.000\.000 Zeichen\./,
    );

    const tokens = page.getByTestId('setting-row-ai.maxOutputTokens');
    await expect(tokens.getByText('Tokens', { exact: true })).toBeVisible();
    await expect(tokens.getByRole('spinbutton')).toHaveAccessibleDescription(
      /256 Tokens bis 200\.000 Tokens/,
    );

    const weight = page.getByTestId('setting-row-search.semanticWeightPercent');
    await expect(weight.getByRole('spinbutton')).toHaveValue('50');
    await expect(weight.getByText('%', { exact: true })).toBeVisible();
    await expect(weight.getByRole('spinbutton')).toHaveAccessibleDescription(
      /Zulässig: 0\s%\sbis 100\s%\./,
    );
  });

  test('says "unlimited" with a switch instead of a 0 (#202)', async ({ page }) => {
    await page.goto('/design-system#einstellungszeile-unbegrenzt');
    const row = page.getByTestId('setting-row-agents.journalRetentionDays');
    const days = row.getByRole('spinbutton');
    const unlimited = row.getByRole('switch', { name: 'Unbegrenzt' });
    await expect(days).toHaveValue('90');
    await expect(unlimited).not.toBeChecked();
    await expect(row.getByText('Zulässig: 1 Tag bis 3.650 Tage.')).toBeVisible();

    // Clearing the number to type a new one never switches the limit off.
    await days.fill('');
    await expect(unlimited).not.toBeChecked();
    await days.fill('14');

    await unlimited.click();
    await expect(unlimited).toBeChecked();
    await expect(days).toBeDisabled();
    await expect(days).toHaveValue('');

    // Stored 0 by default: switching it off brings back 30, not the 0.
    const payloads = page.getByTestId('setting-row-ai.runPayloadRetentionDays');
    await expect(payloads.getByRole('switch')).toBeChecked();
    await payloads.getByRole('switch').click();
    await expect(payloads.getByRole('spinbutton')).toHaveValue('30');
    await expect(payloads.getByRole('spinbutton')).toBeEnabled();
  });
});
