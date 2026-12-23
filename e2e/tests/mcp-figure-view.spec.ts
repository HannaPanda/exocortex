import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type FrameLocator, type Page, test } from '@playwright/test';

/**
 * The view an MCP host draws for a figure (issue #424, ADR-154), as built, in
 * the frame and under the policy the MCP Apps specification prescribes: no
 * origin of its own, no address to reach, only what stands in the document.
 *
 * Needs no deployment, only `packages/mcp-tools/dist/figure-app.html`.
 */
const VIEW = resolve(__dirname, '../../packages/mcp-tools/dist/figure-app.html');

const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'none'",
].join('; ');

const FIGURE = {
  root: 'panel',
  state: { a: 3, wide: false, step: 0 },
  elements: {
    panel: {
      type: 'Panel',
      props: { title: 'Quadrat <b>x</b>' },
      children: ['a', 'wide', 'step', 'area', 'drawing'],
    },
    a: {
      type: 'Slider',
      props: { label: 'Seite', min: 1, max: 10, step: 1, value: { $bindState: '/a' } },
    },
    wide: { type: 'Toggle', props: { label: 'Breit', value: { $bindState: '/wide' } } },
    step: { type: 'Player', props: { label: 'Weiter', steps: 3, value: { $bindState: '/step' } } },
    area: { type: 'Text', props: { text: { $expr: 'concat("Fläche ", prop("a") * prop("a"))' } } },
    drawing: { type: 'Drawing', props: { width: 200, height: 100 }, children: ['rect', 'label'] },
    rect: {
      type: 'Rect',
      props: {
        x: 10,
        y: 10,
        width: { $expr: 'if(prop("wide"), 90, 30)' },
        height: 30,
        tone: 'active',
      },
    },
    label: { type: 'Label', props: { x: 100, y: 50, text: { $expr: 'format(prop("step"))' } } },
  },
};

/** Runs in the page: a host reduced to what the specification asks of it. */
const HOST = `
  const { html, definition } = JSON.parse(document.querySelector('#given').textContent);
  const frame = document.querySelector('iframe');
  const answers = {
    'ui/initialize': ({ id }) => ({
      id,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'test', version: '1' },
        hostCapabilities: {},
        hostContext: { theme: 'dark', locale: 'de-DE' },
      },
    }),
    'ui/notifications/initialized': () => ({
      method: 'ui/notifications/tool-input',
      params: { arguments: { definition } },
    }),
  };
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) return;
    document.body.dataset.asked = (document.body.dataset.asked ?? '') + ' ' + event.data.method;
    const answer = answers[event.data.method]?.(event.data);
    if (answer) frame.contentWindow.postMessage({ jsonrpc: '2.0', ...answer }, '*');
  });
  frame.srcdoc = html;
`;

async function openView(page: Page, definition: string): Promise<FrameLocator> {
  const html = readFileSync(VIEW, 'utf8').replace(
    '<head>',
    `<head><meta http-equiv="Content-Security-Policy" content="${POLICY}">`,
  );
  const given = JSON.stringify({ html, definition }).replaceAll('<', '\\u003c');
  await page.setContent(
    `<iframe sandbox="allow-scripts" width="600" height="500"></iframe>
     <script type="application/json" id="given">${given}</script>
     <script>${HOST}</script>`,
  );
  return page.frameLocator('iframe');
}

test('draws a figure and follows its reader, under the strictest policy', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const view = await openView(page, JSON.stringify(FIGURE));

  // A title is text, whatever stands in it.
  await expect(view.getByRole('heading')).toHaveText('Quadrat <b>x</b>');
  await expect(view.getByText('Fläche 9')).toBeVisible();

  const slider = view.getByRole('slider', { name: 'Seite' });
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(view.getByText('Fläche 16')).toBeVisible();

  await expect(view.locator('rect')).toHaveAttribute('width', '30');
  await view.getByRole('checkbox', { name: 'Breit' }).check();
  await expect(view.locator('rect')).toHaveAttribute('width', '90');

  await view.getByRole('button', { name: 'Weiter' }).click();
  await expect(view.getByText('2 / 3')).toBeVisible();
  await expect(view.locator('text')).toHaveText('1');

  await expect(view.locator('html')).toHaveAttribute('data-theme', 'dark');
  // It speaks about itself and its size and asks the host for nothing.
  const asked = (await page.locator('body').getAttribute('data-asked')) ?? '';
  expect(new Set(asked.trim().split(/\s+/))).toEqual(
    new Set(['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/size-changed']),
  );
  expect(errors).toEqual([]);
});

test('says so where a figure has a mistake', async ({ page }) => {
  const view = await openView(page, '{"root":"nowhere"}');
  await expect(view.getByText('Diese Fassung der Figur hat noch einen Fehler.')).toBeVisible();
});
