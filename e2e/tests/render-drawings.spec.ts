import { expect, test } from '@playwright/test';

import { requireSeedCredentials, workspaceIdFrom } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

const TEMPLATE = [
  '\\documentclass{article}',
  '\\usepackage{fontspec}',
  '\\usepackage{graphicx}',
  '\\providecommand{\\pandocbounded}[1]{#1}',
  '\\begin{document}',
  '$body$',
  '\\end{document}',
].join('\n');

const FIGURE = {
  root: 'panel',
  state: { width: 3 },
  elements: {
    panel: { type: 'Panel', props: { title: 'Area' }, children: ['width', 'area'] },
    width: {
      type: 'Slider',
      props: { label: 'Width', min: 1, max: 9, step: 1, value: { $bindState: '/width' } },
    },
    area: { type: 'Text', props: { text: 'A square of its own.' } },
  },
};

/**
 * That a diagram and a figure reach the PDF as pictures (issue #462). Only the
 * whole chain proves it: both are code in the page, drawn by the worker, and
 * a drawing that failed would leave the code in the text without an error.
 */
test('a PDF shows a page’s diagram and figure as pictures', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+/, { timeout: 60_000 });
  const workspaceId = workspaceIdFrom(page);
  const headers = { origin: new URL(page.url()).origin };
  const stamp = Date.now().toString(36);

  const template = await page.request.post(`/api/workspaces/${workspaceId}/render/templates`, {
    headers,
    data: { name: `Zeichnungen ${stamp}`, source: TEMPLATE },
  });
  expect(template.ok(), await template.text()).toBeTruthy();
  const templateId = ((await template.json()) as { template: { id: string } }).template.id;
  let documentId: string | null = null;

  try {
    const imported = await page.request.post(`/api/workspaces/${workspaceId}/import/markdown`, {
      headers,
      data: {
        parentId: null,
        title: `Zeichnungen ${stamp}`,
        markdown: [
          'Before.',
          '```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```',
          `\`\`\`figure\n${JSON.stringify(FIGURE, null, 2)}\n\`\`\``,
          'After.',
        ].join('\n\n'),
      },
    });
    expect(imported.ok(), await imported.text()).toBeTruthy();
    documentId = ((await imported.json()) as { document: { id: string } }).document.id;

    // Retried for the reason given in `render.spec.ts`: nothing says when the
    // page's Markdown is ready.
    let jobId = '';
    await expect(async () => {
      const started = await page.request.post(`/api/documents/${documentId}/render`, {
        headers,
        data: { templateId },
      });
      expect(started.ok(), await started.text()).toBeTruthy();
      jobId = ((await started.json()) as { job: { id: string } }).job.id;
    }).toPass({ timeout: 90_000, intervals: [2_000] });

    await expect
      .poll(
        async () => {
          const answer = await page.request.get(`/api/render/jobs/${jobId}`);
          return ((await answer.json()) as { job: { status: string } }).job.status.toLowerCase();
        },
        { timeout: 120_000, intervals: [2_000] },
      )
      .toMatch(/completed|failed|cancelled/);

    const artifact = await page.request.get(`/api/render/jobs/${jobId}/artifact`);
    expect(artifact.ok(), await artifact.text()).toBeTruthy();
    const { downloadPath } = (await artifact.json()) as { downloadPath: string };
    const pdf = await (await page.request.get(downloadPath)).body();
    await testInfo.attach('drawings.pdf', { body: pdf, contentType: 'application/pdf' });
    // A picture may carry its transparency as a second picture object.
    const pictures = pdf.toString('latin1').match(/\/Subtype\s*\/Image/g) ?? [];
    expect(pictures.length).toBeGreaterThanOrEqual(2);
  } finally {
    if (documentId !== null) {
      await page.request.delete(`/api/documents/${documentId}`, { headers });
    }
    await page.request.delete(`/api/render/templates/${templateId}`, { headers });
  }
});
