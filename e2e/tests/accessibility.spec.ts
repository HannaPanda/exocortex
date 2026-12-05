import { expect, type Page, test } from '@playwright/test';

import { scan } from '../support/axe';
import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { createDatabase, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Accessibility of the screens people actually use (issue #151).
 *
 * The styleguide gate (#127) owns the canonical components; this file owns the
 * paths through the product, with real data, real permissions and the dialogs
 * as they open over a real page. The matrix, by use and risk:
 *
 * | Path                                  | Method                      |
 * | ------------------------------------- | --------------------------- |
 * | sign-in, forgotten password           | axe, desktop and phone      |
 * | workspace start, page tree            | axe, desktop and phone      |
 * | editor with headings, list, table     | axe, desktop and phone      |
 * | command palette (Strg + K)            | axe + keyboard              |
 * | database table view                   | axe                         |
 * | share dialog                          | axe + focus return          |
 * | comments and AI chat in the side panel| axe + keyboard              |
 * | settings dialog                       | axe + focus trap and return |
 * | search, help, chats, waiting for you  | axe                         |
 *
 * The global administration is not here: the seeded accounts are ordinary
 * users on purpose (`support/fixtures.ts`). What only a person with a screen
 * reader can judge is the checklist in `docs/ui-system.md`.
 *
 * Everything runs in a workspace of its own, created here and removed by the
 * global teardown, so the scan sees the same page on every run.
 */

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

let workspaceId = '';
let pageId = '';

test.use({ storageState: storageStatePath('johanna') });

// The signed-in state of the global setup, not a sign-in of its own: a failed
// test starts a new worker and with it this hook again, and the deployment
// allows ten sign-ins per minute.
test.beforeAll(async ({ browser, baseURL }) => {
  requireSeedCredentials();
  const origin = baseURL as string;
  const context = await browser.newContext({
    httpCredentials: BASIC_AUTH_CREDENTIALS,
    storageState: storageStatePath('johanna'),
  });
  const api = context.request;
  try {
    const created = await api.post(`${origin}/api/workspaces`, {
      data: { name: `Barrierefreiheit ${Date.now().toString(36)}` },
    });
    expect(created.ok(), await created.text()).toBe(true);
    workspaceId = ((await created.json()) as { id: string }).id;
    recordWorkspace(workspaceId);

    const page = await api.post(`${origin}/api/workspaces/${workspaceId}/documents`, {
      data: { title: 'Ein Beispiel mit allem', type: 'PAGE' },
    });
    expect(page.status(), await page.text()).toBe(201);
    pageId = ((await page.json()) as { id: string }).id;

    const markdown = [
      '## Überschrift',
      '',
      'Ein Absatz mit **fettem** Text und einem [Verweis](https://example.org).',
      '',
      '- erster Punkt',
      '- zweiter Punkt',
      '',
      '- [ ] eine offene Aufgabe',
      '- [x] eine erledigte Aufgabe',
      '',
      '| Name | Wert |',
      '| ---- | ---- |',
      '| eins | 1    |',
      '| zwei | 2    |',
      '',
      '```ts',
      'const answer = 42;',
      '```',
      '',
      '> Ein Zitat.',
      '',
    ].join('\n');
    const write = await api.post(`${origin}/api/documents/${pageId}/content`, {
      data: { markdown, mode: 'replace' },
    });
    expect(write.ok(), await write.text()).toBe(true);
  } finally {
    await context.close();
  }
});

function pagePath(): string {
  return `/arbeitsbereich/${workspaceId}/seite/${pageId}`;
}

async function openPage(page: Page, viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(pagePath());
  await expect(page.getByTestId('editor-surface').locator('table')).toBeVisible({
    timeout: 30_000,
  });
}

test.describe('Barrierefreiheit der echten Abläufe: axe', () => {
  test.describe('abgemeldet', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    for (const [name, viewport] of [
      ['Desktop', DESKTOP],
      ['Telefon', PHONE],
    ] as const) {
      test(`Anmeldung (${name})`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto('/anmelden');
        await expect(page.getByRole('button', { name: /Anmelden/ }).first()).toBeVisible();
        await scan(page);
      });
    }

    test('Passwort vergessen', async ({ page }) => {
      await page.goto('/passwort-vergessen');
      await expect(page.locator('form')).toBeVisible();
      await scan(page);
    });
  });

  for (const [name, viewport] of [
    ['Desktop', DESKTOP],
    ['Telefon', PHONE],
  ] as const) {
    test(`Startseite des Arbeitsbereichs (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/arbeitsbereich/${workspaceId}`);
      await expect(page.locator('main')).toBeVisible({ timeout: 30_000 });
      await scan(page);
    });

    test(`Seite im Editor (${name})`, async ({ page }) => {
      await openPage(page, viewport);
      await scan(page);
    });
  }

  test('Befehlspalette', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('open-search').click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await scan(page);
  });

  test('Teilen-Dialog', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('document-actions').click();
    await page.getByTestId('open-share').click();
    await expect(page.getByTestId('share-dialog')).toBeVisible();
    await scan(page);
  });

  for (const tab of ['comments', 'ai', 'activity', 'properties'] as const) {
    test(`Seitenleiste: ${tab}`, async ({ page }) => {
      await openPage(page);
      await page.getByTestId(`context-tab-${tab}`).click();
      await expect(page.getByTestId(`context-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
      await scan(page);
    });
  }

  test('Einstellungsdialog', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('open-global-menu').click();
    await page.getByTestId('menu-open-settings').click();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await scan(page);
  });

  test('Datenbank in der Tabellenansicht', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto(`/arbeitsbereich/${workspaceId}`);
    await expect(page.getByTestId('page-tree')).toBeVisible({ timeout: 30_000 });
    await createDatabase(page, 'Eine Datenbank');
    await expect(page.getByTestId('add-row').first()).toBeVisible({ timeout: 30_000 });
    await scan(page);
  });

  for (const [name, path] of [
    ['Suche', () => `/arbeitsbereich/${workspaceId}/suche`],
    ['Hilfe', () => '/hilfe'],
    ['Chats', () => '/chats'],
    ['Wartet auf dich', () => '/wartet'],
    ['Arbeitsbereich-Einstellungen', () => `/arbeitsbereich/${workspaceId}/einstellungen`],
  ] as const) {
    test(name, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await page.goto(path());
      await expect(page.locator('main')).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState('networkidle');
      await scan(page);
    });
  }
});

/**
 * The keyboard paths through the same screens. What the styleguide checks on
 * the canonical components (#127) is checked here where the components meet
 * the product: opened from a real menu, over a real page, giving the focus
 * back to whatever opened them. The tree has its own file
 * (`page-tree-keyboard.spec.ts`), the chat composer too (`chat-focus.spec.ts`).
 */
/** Walks an open menu with the arrows to an entry, the way a keyboard gets there. */
async function arrowTo(page: Page, testId: string): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    if ((await page.getByTestId(testId).and(page.locator(':focus')).count()) === 1) return;
    await page.keyboard.press('ArrowDown');
  }
}

test.describe('Barrierefreiheit der echten Abläufe: Tastatur', () => {
  test('der erste Tabstopp springt zum Inhalt', async ({ page }) => {
    await openPage(page);
    await page.locator('body').focus();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Zum Inhalt springen' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#exocortex-main$/);
    // The next stop is inside the content, not back in the navigation.
    await page.keyboard.press('Tab');
    await expect(page.locator('#exocortex-main :focus')).toHaveCount(1);
  });

  test('der Titel gibt die Schreibmarke mit der Eingabetaste an den Text weiter', async ({
    page,
  }) => {
    await openPage(page);
    const title = page.getByTestId('document-title');
    await title.focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(page.locator('.ProseMirror')).toBeFocused();
    await expect(title).toHaveValue('Ein Beispiel mit allem');
  });

  test('die Befehlspalette geht mit Strg + K auf, wandert mit Pfeilen und gibt den Fokus zurück', async ({
    page,
  }) => {
    await openPage(page);
    const title = page.getByTestId('document-title');
    await title.focus();
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox');
    await expect(input).toBeFocused();
    const list = page.getByRole('listbox');
    await expect(list.getByRole('option').first()).toBeVisible();
    const first = await input.getAttribute('aria-activedescendant');
    expect(first).not.toBeNull();
    await page.keyboard.press('ArrowDown');
    const second = await input.getAttribute('aria-activedescendant');
    expect(second).not.toBe(first);
    // The active descendant names an option that exists and says it is chosen.
    await expect(page.locator(`[id="${second}"]`)).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(title).toBeFocused();
  });

  test('der Teilen-Dialog öffnet aus dem Seitenmenü, hält den Fokus und gibt ihn zurück', async ({
    page,
  }) => {
    await openPage(page);
    const trigger = page.getByTestId('document-actions');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const item = page.getByTestId('open-share');
    await expect(item).toBeVisible();
    await arrowTo(page, 'open-share');
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByTestId('share-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(':focus')).toHaveCount(1);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      await expect(dialog.locator(':focus')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('der Einstellungsdialog hält den Fokus und gibt ihn dem Menü zurück', async ({ page }) => {
    await openPage(page);
    const trigger = page.getByTestId('open-global-menu');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const item = page.getByTestId('menu-open-settings');
    await expect(item).toBeVisible();
    await arrowTo(page, 'menu-open-settings');
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(':focus')).toHaveCount(1);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      await expect(dialog.locator(':focus')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('die Reiter der Seitenleiste wechseln mit den Pfeiltasten', async ({ page }) => {
    await openPage(page);
    const comments = page.getByTestId('context-tab-comments');
    await comments.click();
    await expect(comments).toBeFocused();
    // One tab stop for the row, the arrows between the tabs (WAI-ARIA tabs).
    await page.keyboard.press('ArrowRight');
    await expect(comments).not.toBeFocused();
    const focused = comments.locator('xpath=..').locator('[role="tab"]:focus');
    await expect(focused).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(focused).toHaveAttribute('aria-selected', 'true');
    await expect(comments).toHaveAttribute('aria-selected', 'false');
    await expect(comments.locator('xpath=..').locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  });
});
