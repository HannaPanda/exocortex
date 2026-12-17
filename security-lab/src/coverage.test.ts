import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { COVERAGE } from './coverage.mjs';
import { classOf, flattenPlaywright } from './report.mjs';

const lab = fileURLToPath(new URL('..', import.meta.url));
const repository = fileURLToPath(new URL('../..', import.meta.url));

describe('the coverage map', () => {
  it('names only files that exist', () => {
    for (const entry of COVERAGE) {
      for (const file of entry.lab) {
        const path = file.includes('/') ? `${lab}${file}` : `${lab}suite/${file}`;
        expect(existsSync(path), `${entry.id}: ${file}`).toBe(true);
      }
      for (const file of entry.elsewhere)
        expect(existsSync(`${repository}${file}`), `${entry.id}: ${file}`).toBe(true);
    }
  });

  it('gives every spec file a class', () => {
    const specs = readdirSync(`${lab}suite`).filter((name) => name.endsWith('.spec.ts'));
    const claimed = new Set(COVERAGE.flatMap((entry) => entry.lab));
    for (const spec of specs) expect(claimed.has(spec), spec).toBe(true);
  });

  it('has the regressions for #177 to #180', () => {
    for (const issue of [177, 178, 179, 180]) {
      expect(COVERAGE.some((entry) => entry.id === `issue-${issue}`)).toBe(true);
    }
  });
});

describe('the report', () => {
  it('files a case under its issue, otherwise under its spec file', () => {
    expect(classOf('regressions.spec.ts', '#179 a file of an archived page')).toBe('issue-179');
    expect(classOf('suite/tenant.spec.ts', 'another workspace › a page')).toBe('tenant');
    expect(classOf('elsewhere.spec.ts', 'nothing')).toBe('unclassified');
  });

  it('flattens a Playwright report with its skip reasons and errors', () => {
    const cases = flattenPlaywright({
      suites: [
        {
          title: 'regressions.spec.ts',
          file: 'regressions.spec.ts',
          specs: [
            {
              title: '#178 skipped',
              tests: [
                {
                  status: 'skipped',
                  annotations: [{ type: 'skip', description: 'Stage 3' }],
                  results: [],
                },
              ],
            },
            {
              title: '#177 failed',
              tests: [
                { status: 'unexpected', results: [{ errors: [{ message: 'boom\nstack' }] }] },
              ],
            },
          ],
          suites: [
            {
              title: 'describe',
              specs: [{ title: 'passed', tests: [{ status: 'expected', results: [] }] }],
            },
          ],
        },
      ],
    });
    expect(cases).toEqual([
      { file: 'regressions.spec.ts', title: '#178 skipped', status: 'skipped', note: 'Stage 3' },
      { file: 'regressions.spec.ts', title: '#177 failed', status: 'failed', note: 'boom' },
      { file: 'regressions.spec.ts', title: 'describe › passed', status: 'passed', note: null },
    ]);
  });
});
