import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { LAB_ORIGIN } from './lab-constants.mjs';
import {
  buildPlan,
  countFindings,
  decide,
  declarePathParameters,
  exceptionProblems,
  EXCLUDED_PATHS,
  MAX_EXCEPTION_DAYS,
} from './zap.mjs';

const seeds = [`${LAB_ORIGIN}/anmelden`, `${LAB_ORIGIN}/api/session`];
const jobTypes = (mode: 'baseline' | 'active') =>
  buildPlan({ mode, seeds, outDir: '/out' }).jobs.map((job: { type: string }) => job.type);

describe('the ZAP plan', () => {
  it('is passive by default: no active scanner in a baseline', () => {
    expect(jobTypes('baseline')).not.toContain('activeScan');
    expect(jobTypes('baseline')).toContain('passiveScan-wait');
  });

  it('adds the active scanner only when asked for', () => {
    expect(jobTypes('active')).toContain('activeScan');
  });

  it('targets the lab and nothing else', () => {
    const plan = buildPlan({ mode: 'baseline', seeds, outDir: '/out' });
    expect(plan.env.contexts).toHaveLength(1);
    expect(plan.env.contexts[0]?.urls).toEqual([LAB_ORIGIN]);
    expect(() =>
      buildPlan({ mode: 'baseline', seeds: ['https://example.com/'], outDir: '/out' }),
    ).toThrow(/outside the lab/);
    expect(() => buildPlan({ mode: 'loud' as 'active', seeds, outDir: '/out' })).toThrow();
  });

  it('never holds the session: the replacer names the variable ZAP reads', () => {
    const text = JSON.stringify(buildPlan({ mode: 'active', seeds, outDir: '/out' }));
    expect(text).toContain('${LAB_ZAP_COOKIE}');
    expect(text).not.toMatch(/session_token=/);
  });

  it('keeps away from what would end its own session', () => {
    const plan = buildPlan({ mode: 'active', seeds, outDir: '/out' });
    expect(plan.env.contexts[0]?.excludePaths).toEqual(EXCLUDED_PATHS);
    expect(
      EXCLUDED_PATHS.some((path) => new RegExp(path).test(`${LAB_ORIGIN}/api/auth/sign-out`)),
    ).toBe(true);
    const spider = plan.jobs.find((job: { type: string }) => job.type === 'spider') as
      { parameters: { postForm: boolean } } | undefined;
    expect(spider?.parameters.postForm).toBe(false);
  });
});

describe('the exception list', () => {
  const today = new Date('2026-12-17');
  const entry = {
    pluginId: '10055',
    reason: 'A decision written down elsewhere, long enough to read.',
    added: '2026-12-17',
    expires: '2027-03-17',
  };

  it('accepts a complete, dated entry', () => {
    expect(exceptionProblems([entry], today)).toEqual([]);
  });

  it('refuses an entry without a reason, past its expiry or too long-lived', () => {
    expect(exceptionProblems([{ ...entry, reason: '' }], today)[0]).toMatch(/reason/);
    expect(exceptionProblems([entry], new Date('2027-04-01'))[0]).toMatch(/expired/);
    expect(exceptionProblems([{ ...entry, expires: '2027-06-01' }], today)[0]).toMatch(
      new RegExp(`${MAX_EXCEPTION_DAYS} days`),
    );
    expect(exceptionProblems([{ ...entry, pluginId: 'csp' }], today)[0]).toMatch(/rule id/);
  });

  it('holds the committed list to the same rules', () => {
    const file = fileURLToPath(new URL('../zap/exceptions.json', import.meta.url));
    const { exceptions } = JSON.parse(readFileSync(file, 'utf8'));
    // Judged on the day each entry was added: an expired entry is red in the
    // run, not here, so this test does not start failing on a calendar date.
    for (const exception of exceptions) {
      expect(exceptionProblems([exception], new Date(exception.added))).toEqual([]);
    }
  });
});

describe('the verdict', () => {
  const report = {
    site: [
      {
        alerts: [
          {
            pluginid: '10055',
            name: 'CSP',
            riskcode: '2',
            instances: [{ uri: `${LAB_ORIGIN}/`, method: 'GET' }],
          },
          {
            pluginid: '40012',
            name: 'Reflected XSS',
            riskcode: '3',
            instances: [{ uri: `${LAB_ORIGIN}/a`, method: 'GET' }],
          },
          { pluginid: '10036', name: 'Server header', riskcode: '1', instances: [] },
        ],
      },
    ],
  };
  const exceptions = [
    {
      pluginId: '10055',
      reason: 'decided elsewhere',
      added: '2026-12-17',
      expires: '2027-03-17',
    },
    { pluginId: '99999', reason: 'matches nothing', added: '2026-12-17', expires: '2027-03-17' },
  ];

  it('is red from medium up unless an exception names the rule', () => {
    const { findings, unused } = decide(report, exceptions);
    const status = Object.fromEntries(
      findings.map((finding: { pluginId: string; status: string }) => [
        finding.pluginId,
        finding.status,
      ]),
    );
    expect(status).toEqual({ '10055': 'excepted', '40012': 'red', '10036': 'counted' });
    expect(unused.map((entry: { pluginId: string }) => entry.pluginId)).toEqual(['99999']);
  });

  it('holds an exception to its address when it names one', () => {
    const narrowed = [
      {
        pluginId: '10055',
        url: '^http://localhost:8080/other$',
        reason: 'decided elsewhere',
        added: '2026-12-17',
        expires: '2027-03-17',
      },
    ];
    const { findings } = decide(report, narrowed);
    expect(findings[0]?.status).toBe('red');
  });

  it('counts by risk and by status', () => {
    const counts = countFindings(decide(report, exceptions).findings);
    expect(counts.byRisk).toEqual({ high: 1, medium: 1, low: 1, info: 0 });
    expect(counts.byStatus).toEqual({ red: 1, excepted: 1, counted: 1 });
  });
});

describe('declarePathParameters', () => {
  it('declares what a path uses and an operation forgot, and nothing else', () => {
    const document = {
      paths: {
        '/a/{id}': {
          get: { parameters: [{ name: 'id', in: 'path', required: true }] },
          post: {},
        },
        '/b/{x}/{y}': { parameters: [{ name: 'x', in: 'path' }], delete: { parameters: [] } },
        '/c': { get: {} },
      },
    };
    expect(declarePathParameters(document)).toBe(2);
    expect(document.paths['/a/{id}'].post).toEqual({
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    });
    expect(
      document.paths['/b/{x}/{y}'].delete.parameters.map((p: { name: string }) => p.name),
    ).toEqual(['y']);
    expect(declarePathParameters(document)).toBe(0);
  });
});
