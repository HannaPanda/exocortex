import { describe, expect, it } from 'vitest';

import { gatherRelease, releaseMarkdown } from './release.mjs';

const STARTED = '2026-12-17T20:00:00.000Z';
const LATER = '2026-12-17T20:10:00.000Z';
const EARLIER = '2026-12-17T19:00:00.000Z';

const staticReport = (overrides: Record<string, unknown> = {}) => ({
  generatedAt: LATER,
  verdict: 'green',
  mode: 'release',
  database: { UpdatedAt: '2026-12-17T13:12:33Z', DownloadedAt: '2026-12-17T15:30:32Z' },
  problems: [],
  semgrep: { findings: 80, blocking: [], accepted: 73 },
  trivy: {
    decided: { HIGH: 3 },
    blocking: [],
    expired: [],
    excepted: 3,
    deferred: [],
    images: { scanned: [{}, {}, {}, {}], missing: [] },
  },
  ...overrides,
});
const sandboxReport = (overrides: Record<string, unknown> = {}) => ({
  generatedAt: LATER,
  verdict: 'green',
  mode: 'release',
  results: [{ status: 'passed' }, { status: 'passed' }],
  ...overrides,
});
const suiteReport = (overrides: Record<string, unknown> = {}) => ({
  generatedAt: LATER,
  missing: [],
  cases: [
    { source: 'host', status: 'passed' },
    { source: 'suite', status: 'passed' },
    { source: 'sandbox', status: 'passed' },
  ],
  ...overrides,
});
const zapReport = (overrides: Record<string, unknown> = {}) => ({
  generatedAt: LATER,
  verdict: 'green',
  mode: 'baseline',
  counts: {
    alerts: 7,
    byRisk: { high: 0, medium: 12, low: 2, info: 7 },
    byStatus: { red: 0, excepted: 12 },
  },
  ...overrides,
});

const green = {
  startedAt: STARTED,
  finishedAt: LATER,
  commit: { sha: 'abc', dirty: false, artefacts: 'abc' },
  exitStatus: { static: 0, sandbox: 0, up: 0, test: 0, zap: 0, down: 0 },
  staticReport: staticReport(),
  sandboxReport: sandboxReport(),
  suiteReport: suiteReport(),
  zapReport: zapReport(),
};

describe('the release verdict', () => {
  it('is green and releasable when every part ran green on a clean commit', () => {
    const release = gatherRelease(green);
    expect(release.verdict).toBe('green');
    expect(release.releasable).toBe(true);
    expect(release.parts.map((part) => part.verdict)).toEqual(['green', 'green', 'green', 'green']);
    // The broker's cases are the sandbox part's, not the suite's twice.
    expect(release.parts[2]?.numbers.cases).toBe(2);
    expect(release.trivyDatabase?.UpdatedAt).toBe('2026-12-17T13:12:33Z');
  });

  it.each([
    [
      'a static report from before the run',
      { staticReport: staticReport({ generatedAt: EARLIER }) },
    ],
    ['static checks in the PR mode', { staticReport: staticReport({ mode: 'pr' }) }],
    ['red static checks', { staticReport: staticReport({ verdict: 'red' }) }],
    ['no sandbox report', { sandboxReport: null }],
    ['a skipped TeX image', { sandboxReport: sandboxReport({ results: [{ status: 'skipped' }] }) }],
    ['a lab that did not come up', { exitStatus: { ...green.exitStatus, up: 1 } }],
    [
      'a failed case',
      { suiteReport: suiteReport({ cases: [{ source: 'suite', status: 'failed' }] }) },
    ],
    ['an incomplete suite', { suiteReport: suiteReport({ missing: ['suite (suite.json)'] }) }],
    ['red ZAP', { zapReport: zapReport({ verdict: 'red' }) }],
    ['no ZAP', { zapReport: null }],
    ['a lab left behind', { exitStatus: { ...green.exitStatus, down: 1 } }],
  ])('is red for %s', (_what, change) => {
    const release = gatherRelease({ ...green, ...change });
    expect(release.verdict).toBe('red');
    expect(release.releasable).toBe(false);
  });

  it('is green but stands for no commit on a dirty tree or foreign artefacts', () => {
    const dirty = gatherRelease({
      ...green,
      commit: { sha: 'abc', dirty: true, artefacts: 'abc' },
    });
    expect(dirty.verdict).toBe('green');
    expect(dirty.releasable).toBe(false);
    const foreign = gatherRelease({
      ...green,
      commit: { sha: 'abc', dirty: false, artefacts: 'def' },
    });
    expect(foreign.releasable).toBe(false);
    expect(releaseMarkdown(foreign)).toContain('not this commit');
  });
});
