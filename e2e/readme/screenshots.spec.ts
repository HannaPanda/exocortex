import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * The README's screenshots (issue #190), taken from the real application.
 *
 * Signs in as a throwaway account, fills its workspace with a small, made-up
 * English project (pages, links between them, a task database) and takes one
 * picture per screen into `docs/images/readme/`. Run it through
 * `readme.config.ts`; `docs/local-development.md` ("README screenshots") has
 * the whole recipe, including the account and the clean-up.
 *
 * Every word on these pages is invented. Nothing here may ever be pointed at a
 * real person's workspace: the pictures go into a public repository.
 */

const OUTPUT_DIR = join(__dirname, '..', '..', 'docs', 'images', 'readme');
const EMAIL = process.env.README_DEMO_EMAIL ?? '';
const PASSWORD = process.env.README_DEMO_PASSWORD ?? '';
const WORKSPACE_NAME = process.env.README_DEMO_WORKSPACE ?? 'Field Notes';
/** Set to 0 to skip the one picture that costs a real AI run. */
const WITH_AI = process.env.README_DEMO_AI !== '0';

const SHOWCASE = 'Rainwater Harvesting Pilot';

interface PageSeed {
  key: string;
  title: string;
  icon: string;
  parent?: string;
  type?: 'PAGE' | 'COLLECTION';
  markdown?: string;
}

const PAGES: PageSeed[] = [
  {
    key: 'welcome',
    title: 'Welcome',
    icon: '👋',
    markdown: [
      'This workspace collects the notes of a small community garden: what we try, what we measure and what we decide.',
      '',
      '- Current project: [[Rainwater Harvesting Pilot]]',
      '- Open work: [[Tasks]]',
      '- Words we keep using: [[Glossary]]',
    ].join('\n'),
  },
  { key: 'projects', title: 'Projects', icon: '📁' },
  {
    key: 'showcase',
    title: SHOWCASE,
    icon: '💧',
    parent: 'projects',
    markdown: [
      '> [!info] 💡 Goal',
      '> Collect the runoff from the tool shed roof and cover at least half of the summer watering with it.',
      '',
      '## Overview',
      '',
      'The pilot runs from March to September. Two 1,000-litre tanks stand beside the tool shed, and the overflow leads into the swale behind the herb beds. Background reading is in [[Rainfall Records]] and [[Soil Moisture Sensors]].',
      '',
      '## Milestones',
      '',
      '- [x] Measure the roof area of the tool shed',
      '- [x] Order two tanks and a first-flush diverter',
      '- [ ] Fit the gutters and the diverter',
      '- [ ] Calibrate the [[Soil Moisture Sensors]]',
      '- [ ] Review the results at the end of the season',
      '',
      '## Budget',
      '',
      '| Item | Quantity | Cost (EUR) |',
      '| --- | --- | --- |',
      '| Tank, food grade, 1,000 l | 2 | 180 |',
      '| First-flush diverter | 1 | 45 |',
      '| Gutter and downpipe | 6 m | 60 |',
      '| Soil moisture sensor | 4 | 96 |',
      '',
      '## Open questions',
      '',
      '1. Does the overflow into the swale need a permit? See [[Greywater Guidelines]].',
      '2. Which beds get the water first in a dry week?',
      '',
      'Decisions so far are in [[Kickoff Meeting]] and [[Site Visit Notes]].',
    ].join('\n'),
  },
  {
    key: 'seeds',
    title: 'Seed Library',
    icon: '🌱',
    parent: 'projects',
    markdown:
      'A shelf of labelled jars in the tool shed. Anyone may take seeds and brings some back at the end of the season. Watering for the seedlings comes from the [[Rainwater Harvesting Pilot]].',
  },
  { key: 'research', title: 'Research', icon: '🔬' },
  {
    key: 'sensors',
    title: 'Soil Moisture Sensors',
    icon: '📡',
    parent: 'research',
    markdown: [
      'Capacitive sensors corrode less than resistive ones and are good enough to tell "dry" from "wet".',
      '',
      '## Placement',
      '',
      'One sensor per bed, 10 cm deep, away from the drip line. Readings are compared with [[Rainfall Records]].',
    ].join('\n'),
  },
  {
    key: 'greywater',
    title: 'Greywater Guidelines',
    icon: '📜',
    parent: 'research',
    markdown:
      'Rainwater from a roof is not greywater, but an overflow into the ground can still need a notice to the local water authority. Relevant for the [[Rainwater Harvesting Pilot]].',
  },
  {
    key: 'rainfall',
    title: 'Rainfall Records',
    icon: '🌧️',
    parent: 'research',
    markdown: [
      'Monthly rainfall from the weather station two streets away.',
      '',
      '| Month | Rain (mm) |',
      '| --- | --- |',
      '| April | 41 |',
      '| May | 63 |',
      '| June | 58 |',
      '| July | 72 |',
      '',
      'Used to size the tanks for the [[Rainwater Harvesting Pilot]].',
    ].join('\n'),
  },
  { key: 'meetings', title: 'Meetings', icon: '🗓️' },
  {
    key: 'kickoff',
    title: 'Kickoff Meeting',
    icon: '🚀',
    parent: 'meetings',
    markdown: [
      '## Decisions',
      '',
      '- Start with two tanks rather than four.',
      '- The sensors are bought only after the gutters are in place.',
      '',
      'See [[Rainwater Harvesting Pilot]] and [[Tasks]].',
    ].join('\n'),
  },
  {
    key: 'visit',
    title: 'Site Visit Notes',
    icon: '📝',
    parent: 'meetings',
    markdown:
      'The tool shed roof is about 14 m². The north corner sits lower, so the downpipe goes there. Next step recorded in [[Tasks]]; background in [[Greywater Guidelines]].',
  },
  {
    key: 'glossary',
    title: 'Glossary',
    icon: '📖',
    markdown: [
      '**Swale**: a shallow ditch that lets water soak into the ground.',
      '',
      '**First-flush diverter**: sends the first, dirtiest litres of a shower past the tank.',
      '',
      'Used throughout [[Rainwater Harvesting Pilot]] and [[Soil Moisture Sensors]].',
    ].join('\n'),
  },
  { key: 'tasks', title: 'Tasks', icon: '✅', type: 'COLLECTION' },
];

interface TaskSeed {
  title: string;
  status: string;
  priority: string;
  due: string;
  hours: number;
}

const STATUSES = [
  { label: 'Backlog', color: 'gray' },
  { label: 'In progress', color: 'blue' },
  { label: 'Review', color: 'purple' },
  { label: 'Done', color: 'green' },
] as const;

const PRIORITIES = [
  { label: 'Low', color: 'gray' },
  { label: 'Medium', color: 'yellow' },
  { label: 'High', color: 'red' },
] as const;

const TASKS: TaskSeed[] = [
  {
    title: 'Measure the shed roof',
    status: 'Done',
    priority: 'Medium',
    due: '2026-03-06',
    hours: 1,
  },
  { title: 'Order tanks', status: 'Done', priority: 'High', due: '2026-03-13', hours: 2 },
  { title: 'Fit gutters', status: 'In progress', priority: 'High', due: '2026-04-10', hours: 6 },
  {
    title: 'Install first-flush diverter',
    status: 'In progress',
    priority: 'Medium',
    due: '2026-04-17',
    hours: 3,
  },
  {
    title: 'Ask about the overflow permit',
    status: 'Review',
    priority: 'High',
    due: '2026-04-03',
    hours: 1,
  },
  {
    title: 'Calibrate moisture sensors',
    status: 'Backlog',
    priority: 'Medium',
    due: '2026-05-08',
    hours: 4,
  },
  {
    title: 'Paint the tanks dark green',
    status: 'Backlog',
    priority: 'Low',
    due: '2026-05-22',
    hours: 3,
  },
  { title: 'Season review', status: 'Backlog', priority: 'Low', due: '2026-09-25', hours: 2 },
];

interface TreeNode {
  id: string;
  title: string;
  children: TreeNode[];
}

async function json<T>(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  data?: unknown,
): Promise<T> {
  const response = await request.fetch(path, { method, data });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

function flatten(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** Creates the demo pages and the task database, unless an earlier run did. */
async function seed(request: APIRequestContext, workspaceId: string): Promise<Map<string, string>> {
  const tree = await json<{ nodes: TreeNode[] }>(
    request,
    'GET',
    `/api/workspaces/${workspaceId}/documents/tree`,
  );
  const existing = flatten(tree.nodes);
  const ids = new Map<string, string>();
  if (existing.some((node) => node.title === SHOWCASE)) {
    for (const page of PAGES) {
      const found = existing.find((node) => node.title === page.title);
      if (found !== undefined) ids.set(page.key, found.id);
    }
    return ids;
  }
  expect(existing, 'the demo workspace has to start empty').toHaveLength(0);

  // Every page first, so that each [[link]] finds its target when the text is written.
  for (const page of PAGES) {
    const created = await json<{ id: string }>(
      request,
      'POST',
      `/api/workspaces/${workspaceId}/documents`,
      {
        title: page.title,
        icon: page.icon,
        type: page.type ?? 'PAGE',
        parentId: page.parent === undefined ? null : ids.get(page.parent),
      },
    );
    ids.set(page.key, created.id);
  }
  for (const page of PAGES) {
    if (page.markdown === undefined) continue;
    await json(request, 'POST', `/api/documents/${ids.get(page.key)}/content`, {
      markdown: page.markdown,
      mode: 'replace',
    });
  }

  const databaseId = ids.get('tasks') as string;
  interface Property {
    id: string;
    options?: { id: string; label: string }[];
  }
  const status = await json<Property>(request, 'POST', `/api/documents/${databaseId}/properties`, {
    type: 'SELECT',
    name: 'Status',
    options: STATUSES,
  });
  const priority = await json<Property>(
    request,
    'POST',
    `/api/documents/${databaseId}/properties`,
    { type: 'SELECT', name: 'Priority', options: PRIORITIES },
  );
  const due = await json<Property>(request, 'POST', `/api/documents/${databaseId}/properties`, {
    type: 'DATE',
    name: 'Due',
  });
  const hours = await json<Property>(request, 'POST', `/api/documents/${databaseId}/properties`, {
    type: 'NUMBER',
    name: 'Hours',
  });
  const optionId = (property: Property, label: string): string => {
    const option = property.options?.find((candidate) => candidate.label === label);
    if (option === undefined) throw new Error(`No option ${label}`);
    return option.id;
  };
  for (const task of TASKS) {
    await json(request, 'POST', `/api/documents/${databaseId}/rows`, {
      title: task.title,
      values: [
        { propertyId: status.id, value: optionId(status, task.status) },
        { propertyId: priority.id, value: optionId(priority, task.priority) },
        { propertyId: due.id, value: task.due },
        { propertyId: hours.id, value: task.hours },
      ],
    });
  }
  // The board first, so it is the view the database opens with.
  const board = await json<{ id: string }>(request, 'POST', `/api/documents/${databaseId}/views`, {
    type: 'BOARD',
    name: 'Board',
  });
  await json(request, 'PATCH', `/api/documents/${databaseId}/views/${board.id}`, {
    groupByPropertyId: status.id,
  });
  await json(request, 'POST', `/api/documents/${databaseId}/views`, {
    type: 'TABLE',
    name: 'All tasks',
  });
  return ids;
}

/**
 * Re-encodes a PNG screenshot as WebP, in the browser that took it: Chromium
 * already carries an encoder, so the script needs no image library. A string
 * expression rather than a function, because `e2e/` is typed without a DOM on
 * purpose (see `presetPanelPreference` in `support/fixtures.ts`).
 */
async function toWebp(page: Page, png: Buffer): Promise<Buffer> {
  const dataUrl = (await page.evaluate(`(async () => {
    const image = new Image();
    image.src = 'data:image/png;base64,${png.toString('base64')}';
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', 0.88);
  })()`)) as string;
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

async function capture(page: Page, name: string): Promise<void> {
  // Let fonts, lazy panels and the editor's decorations settle.
  await page.evaluate('document.fonts.ready');
  await page.waitForTimeout(1_500);
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  const converter = await page.context().newPage();
  const webp = await toWebp(converter, png);
  await converter.close();
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(join(OUTPUT_DIR, `${name}.webp`), webp);
}

test('README screenshots', async ({ page, baseURL }) => {
  expect(EMAIL, 'README_DEMO_EMAIL is required').not.toBe('');
  expect(PASSWORD, 'README_DEMO_PASSWORD is required').not.toBe('');
  expect(EMAIL.endsWith('@exocortex.test'), 'use a throwaway account on @exocortex.test').toBe(
    true,
  );

  const signIn = await page.request.post('/api/auth/sign-in/email', {
    data: { email: EMAIL, password: PASSWORD },
    headers: { origin: baseURL ?? '' },
  });
  expect(signIn.ok(), await signIn.text()).toBe(true);

  const { workspaces } = await json<{ workspaces: { id: string; name: string }[] }>(
    page.request,
    'GET',
    '/api/workspaces',
  );
  const workspace = workspaces.find((candidate) => candidate.name === WORKSPACE_NAME);
  if (workspace === undefined) throw new Error(`No workspace named ${WORKSPACE_NAME}`);
  const ids = await seed(page.request, workspace.id);
  const pageUrl = (key: string): string =>
    `/arbeitsbereich/${workspace.id}/seite/${ids.get(key) ?? ''}`;

  // 1. A page with the tree beside it. The side panel stays closed until the
  // AI picture, which is the one about it (the choice is remembered per browser).
  await page.goto(pageUrl('showcase'));
  await expect(page.getByTestId('page-tree')).toBeVisible();
  await page.getByTestId('toggle-context').click();
  await expect(page.getByText('Fit the gutters and the diverter', { exact: true })).toBeVisible();
  await capture(page, 'page-editor');

  // 2. The command palette over that page.
  await page.getByTestId('open-search').click();
  const palette = page.getByRole('listbox');
  await expect(palette).toBeVisible();
  await page.keyboard.type('rain');
  await expect(palette.getByRole('option', { name: /Rainfall Records/ })).toBeVisible();
  await capture(page, 'command-palette');
  await page.keyboard.press('Escape');

  // 3. The task database as a board.
  await page.goto(pageUrl('tasks'));
  await expect(page.getByText('Fit gutters', { exact: true }).first()).toBeVisible();
  await capture(page, 'database-board');

  // 4. The knowledge map.
  await page.goto(`/arbeitsbereich/${workspace.id}/karte`);
  await expect(page.getByTestId('knowledge-map-canvas').locator('canvas').first()).toBeVisible();
  // Tree lines too, so rows hang on their database instead of floating alone.
  await page.getByTestId('map-kind-tree').click();
  // The layout keeps moving for a while after the first frame; then fit it in.
  await page.waitForTimeout(8_000);
  await page.locator('h1 + button').first().click();
  await page.waitForTimeout(3_000);
  await capture(page, 'knowledge-map');

  // 5. The AI panel answering about the open page: one real run.
  if (WITH_AI) {
    await page.goto(pageUrl('showcase'));
    await page.getByTestId('toggle-context').click();
    await page.getByTestId('context-tab-ai').click();
    // A rerun in the same workspace starts a fresh chat rather than adding to the last one.
    if ((await page.getByTestId('ai-question').count()) > 0) {
      await page.getByTestId('ai-new-conversation').click();
    }
    await page
      .getByTestId('ai-input')
      .fill('Which milestones of this pilot are still open, and which task is due next?');
    await page.getByTestId('ai-send').click();
    const activity = page.getByTestId('ai-run-activity');
    await expect(activity).toBeVisible();
    await expect(activity).toBeHidden({ timeout: 300_000 });
    // Read the finished conversation back as it is stored, not as it streamed in.
    await page.reload();
    await expect(page.getByTestId('ai-answer').last()).toBeVisible();
    // Fold the run's steps away, then show where the final answer starts.
    const trace = page.getByTestId('ai-run-trace-toggle').last();
    if ((await trace.getAttribute('aria-expanded')) === 'true') await trace.click();
    await page.evaluate(
      `[...document.querySelectorAll('[data-testid="ai-answer"]')].at(-1)?.scrollIntoView({ block: 'start' })`,
    );
    await capture(page, 'ai-panel');
  }
});
