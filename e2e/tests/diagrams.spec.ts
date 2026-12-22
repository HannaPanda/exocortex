import { expect, type Page, test } from '@playwright/test';

import { createPage, requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Diagrams of issue #424: a code block in the language `mermaid` is drawn.
 * What the drawing holds, and that nothing in it runs, is covered in
 * `packages/editor/src/diagram.test.ts`; this is the page around it.
 */
const SOURCE = 'flowchart LR\n  accTitle: Weg\n  A[Antrag] --> B[Fertig]';

const block = (page: Page) => page.locator('.exocortex-editor pre').first();
const picture = (page: Page) => page.getByTestId('diagram').locator('img').first();
const toggle = (page: Page) => page.getByTestId('diagram-source-toggle').first();

async function openEditor(page: Page): Promise<void> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  await createPage(page, `Diagramm ${Date.now().toString(36)}`);
  await page.getByTestId('editor-surface').click();
}

test('a diagram is drawn while its text is written, and stands alone afterwards', async ({
  page,
}) => {
  await openEditor(page);
  await page.keyboard.type('Vorher');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/mermaid');
  await expect(page.getByTestId('slash-option-diagram')).toBeVisible();
  await page.keyboard.press('Enter');

  // The caret stands in it: text and picture together.
  await expect(picture(page)).toBeVisible({ timeout: 20_000 });
  await expect(block(page)).toHaveAttribute('data-diagram', 'source');
  const before = await picture(page).getAttribute('src');
  await page.keyboard.type(' --> Neuland');
  await expect(block(page)).toContainText('Neuland');
  await expect(picture(page)).not.toHaveAttribute('src', before ?? '');
  await expect(picture(page)).toHaveAttribute('src', /Neuland/);

  // Elsewhere only the picture is left, and the button brings the text back.
  await page.locator('.exocortex-editor p').first().click();
  await expect(block(page)).toHaveAttribute('data-diagram', 'picture');
  await toggle(page).click();
  await expect(block(page)).toHaveAttribute('data-diagram', 'source');
  await toggle(page).click();
  await expect(block(page)).toHaveAttribute('data-diagram', 'picture');

  await page.getByTestId('diagram').getByRole('button').first().click();
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A diagram at the top of a page nobody has clicked into shows its picture.
  await page.locator('.exocortex-editor p').first().click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await expect(page.locator('.exocortex-editor pre').first()).toBeVisible();
  await page.waitForTimeout(3000);
  await page.reload();
  await expect(picture(page)).toBeVisible({ timeout: 20_000 });
  await expect(block(page)).toHaveAttribute('data-diagram', 'picture');
});

test('a broken source keeps the last picture and names its line', async ({ page }) => {
  await openEditor(page);
  await page.keyboard.type('/mermaid');
  await expect(page.getByTestId('slash-option-diagram')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(picture(page)).toBeVisible({ timeout: 20_000 });
  await page.keyboard.type(' -->');
  await expect(page.getByTestId('diagram-error')).toContainText('Zeile 2');
  await expect(picture(page)).toBeVisible();
  // Without a picture of this text the text stays in sight.
  await expect(block(page)).toHaveAttribute('data-diagram', 'source');
});

/** A page holding one code block, opened behind a public link. */
async function sharedBlock(
  page: Page,
  language: string,
  source: string,
): Promise<{ warnings: string[]; cleanup: () => Promise<void> }> {
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const created = await page.request.post(`/api/workspaces/${workspaceIdFrom(page)}/documents`, {
    data: { title: `Diagramm geteilt ${Date.now().toString(36)}`, type: 'PAGE' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: documentId } = (await created.json()) as { id: string };
  const write = await page.request.post(`/api/documents/${documentId}/content`, {
    data: { markdown: `\`\`\`${language}\n${source}\n\`\`\`\n`, mode: 'replace' },
  });
  expect(write.ok(), await write.text()).toBe(true);
  const { warnings } = (await write.json()) as { warnings: string[] };
  const granted = await page.request.post(`/api/documents/${documentId}/shares`, {
    data: { kind: 'PUBLIC_LINK', scope: 'PAGE_ONLY' },
  });
  expect(granted.status(), await granted.text()).toBe(201);
  const { share } = (await granted.json()) as { share: { id: string; token: string } };
  const open = async (): Promise<boolean> => {
    await page.goto(`/freigabe/${share.token}`);
    return page
      .getByTestId('diagram')
      .waitFor({ timeout: 5_000 })
      .then(
        () => true,
        () => false,
      );
  };
  // The reader shows the stored Markdown, which the worker derives a moment later.
  await expect.poll(open, { timeout: 60_000 }).toBe(true);
  return {
    warnings,
    cleanup: async () => {
      await page.request.delete(`/api/shares/${share.id}`);
      await page.request.post(`/api/documents/${documentId}/archive`);
    },
  };
}

test('a shared page shows the diagram, with its text behind the button', async ({ page }) => {
  const { cleanup } = await sharedBlock(page, 'mermaid', SOURCE);
  try {
    await expect(picture(page)).toHaveAttribute('alt', 'Weg');
    await expect(page.getByTestId('chat-code-block')).toHaveCount(0);
    await toggle(page).click();
    await expect(page.getByTestId('chat-code-block')).toContainText('A[Antrag] --> B[Fertig]');
  } finally {
    await cleanup();
  }
});

const FIGURE = JSON.stringify({
  root: 'p',
  state: { an: false, zins: 3 },
  elements: {
    p: { type: 'Panel', props: { title: 'Zinsen' }, children: ['an', 'zins', 'bild', 'text'] },
    an: { type: 'Toggle', props: { label: 'Mit Kreis', value: { $bindState: '/an' } } },
    zins: {
      type: 'Slider',
      props: { label: 'Zins', min: 0, max: 10, step: 1, value: { $bindState: '/zins' } },
    },
    bild: { type: 'Drawing', props: { width: 100, height: 40 }, children: ['kreis'] },
    kreis: {
      type: 'Circle',
      props: { x: 50, y: 20, r: { $expr: 'if(prop("an"), prop("zins"), 0)' } },
    },
    text: {
      type: 'Text',
      props: { text: { $expr: 'concat("Betrag: ", prop("zins") * 100, " €")' } },
    },
  },
});

test('a figure on a shared page answers its controls without the network', async ({ page }) => {
  const { warnings, cleanup } = await sharedBlock(page, 'figure', FIGURE);
  try {
    expect(warnings).toEqual([]);
    const figure = page.getByRole('group', { name: 'Zinsen' });
    await expect(figure).toContainText('Betrag: 300 €');
    const calls: string[] = [];
    page.on('request', (request) => calls.push(request.url()));
    await figure.getByRole('switch', { name: 'Mit Kreis' }).click();
    await expect(figure.locator('circle')).toHaveAttribute('r', '3');
    await figure.getByRole('slider', { name: 'Zins' }).press('ArrowRight');
    await expect(figure).toContainText('Betrag: 400 €');
    await expect(figure.locator('circle')).toHaveAttribute('r', '4');
    expect(calls.filter((url) => url.includes('/api/'))).toEqual([]);
  } finally {
    await cleanup();
  }
});

test('a figure that is not right warns its writer and shows its text', async ({ page }) => {
  const broken = FIGURE.replace('"max":10', '"max":-1');
  const { warnings, cleanup } = await sharedBlock(page, 'figure', broken);
  try {
    expect(warnings.join()).toContain('elements.zins.props.max');
    await expect(page.getByTestId('diagram-error')).toContainText('elements.zins.props.max');
    await expect(page.getByTestId('chat-code-block')).toBeVisible();
  } finally {
    await cleanup();
  }
});
