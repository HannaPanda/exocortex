import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  evaluateSemgrep,
  evaluateTrivy,
  findingsFromSemgrep,
  findingsFromTrivy,
  ruleIdOf,
  validateBaseline,
  validateTrivyExceptions,
} from './static-policy.mjs';

const lab = fileURLToPath(new URL('..', import.meta.url));
// A fixed day, so the expiry checks stay deterministic; it has to be at least
// the newest `added` date in the committed exceptions.
const today = '2026-12-21';

const semgrepFinding = (overrides: Record<string, unknown> = {}) => ({
  rule: 'exo-public-route',
  origin: 'project' as const,
  path: 'apps/api/src/health/health.controller.ts',
  line: 37,
  text: "live(): { status: 'ok' } {",
  severity: 'WARNING',
  message: 'm',
  ...overrides,
});

const trivyFinding = (overrides: Record<string, unknown> = {}) => ({
  kind: 'vulnerability' as const,
  id: 'CVE-2026-0001',
  target: 'image:exocortex-stealth-fetch:local',
  type: 'debian',
  package: 'libfoo',
  installed: '1.0',
  fixed: '1.1',
  severity: 'HIGH',
  title: 't',
  ...overrides,
});

const exception = (overrides: Record<string, unknown> = {}) => ({
  id: 'CVE-2026-0001',
  target: 'image:exocortex-stealth-fetch:local',
  reason: 'No fixed package in the base image yet; rebuild once Debian ships it.',
  added: '2026-12-17',
  expires: '2027-01-31',
  ...overrides,
});

describe('the committed lists', () => {
  it('are well formed today', () => {
    const baseline = JSON.parse(readFileSync(`${lab}semgrep/baseline.json`, 'utf8'));
    const exceptions = JSON.parse(readFileSync(`${lab}trivy/exceptions.json`, 'utf8'));
    // The real day: these entries never expire, so only a date ahead can fail.
    // An exception does expire, which the static run judges and not this test.
    const now = new Date().toISOString().slice(0, 10);
    expect(validateBaseline(baseline, now)).toEqual([]);
    expect(validateTrivyExceptions(exceptions, today)).toEqual([]);
  });
});

describe('the Semgrep baseline', () => {
  it('refuses an entry without a reason or a review date', () => {
    const problems = validateBaseline(
      { entries: [{ rule: 'r', path: 'a.ts', reason: 'too short' }] },
      today,
    );
    expect(problems.join(' ')).toMatch(/reason must say why/);
    expect(problems.join(' ')).toMatch(/reviewed must be a date/);
  });

  it('refuses an absolute path and a duplicate', () => {
    const entry = {
      rule: 'r',
      path: '/etc/x',
      reason: 'a reason long enough to count',
      reviewed: today,
    };
    const problems = validateBaseline({ entries: [entry, entry] }, today);
    expect(problems.join(' ')).toMatch(/repository-relative/);
    expect(problems.join(' ')).toMatch(/repeats/);
  });

  it('accepts a finding by its line text, and only that line', () => {
    const entry = {
      rule: 'exo-public-route',
      path: 'apps/api/src/health/health.controller.ts',
      line: "live(): { status: 'ok' } {",
      reason: 'answers status words only',
      reviewed: today,
    };
    const other = semgrepFinding({ line: 99, text: 'async other() {' });
    const result = evaluateSemgrep([semgrepFinding(), other], [entry]);
    expect(result.accepted).toHaveLength(1);
    expect(result.blocking).toEqual([other]);
  });

  it('accepts every finding of a rule in a file when the entry names no line', () => {
    const entry = { rule: 'exo-public-route', path: 'apps/api/src/health/health.controller.ts' };
    const result = evaluateSemgrep(
      [semgrepFinding(), semgrepFinding({ line: 45, text: 'x' })],
      [entry],
    );
    expect(result.accepted).toHaveLength(2);
    expect(result.blocking).toEqual([]);
  });

  it('turns ERROR and WARNING red, counts INFO, and reports an unused entry', () => {
    const unused = { rule: 'gone', path: 'a.ts' };
    const result = evaluateSemgrep(
      [semgrepFinding({ severity: 'ERROR' }), semgrepFinding({ severity: 'INFO', line: 2 })],
      [unused],
    );
    expect(result.blocking).toHaveLength(1);
    expect(result.reported).toHaveLength(1);
    expect(result.unused).toEqual([unused]);
  });

  it('reads the rule id and the path out of Semgrep’s report', () => {
    expect(ruleIdOf('lab.semgrep.rules.exo-public-route')).toBe('exo-public-route');
    const [finding] = findingsFromSemgrep(
      {
        results: [
          {
            check_id: 'lab.semgrep.public.javascript.lang.security.detect-redos',
            path: './apps/x.ts',
            start: { line: 2 },
            extra: { severity: 'WARNING', message: 'a\n  b' },
          },
        ],
      },
      () => '  const a = 1;  ',
    );
    expect(finding).toMatchObject({
      rule: 'detect-redos',
      origin: 'public',
      path: 'apps/x.ts',
      text: 'const a = 1;',
      message: 'a b',
    });
  });
});

describe('the Trivy exceptions', () => {
  it('refuses an exception without a reason, past 90 days, or with both id and class', () => {
    const problems = validateTrivyExceptions(
      {
        exceptions: [
          exception({ reason: 'short' }),
          exception({ id: 'CVE-2026-0002', expires: '2027-06-01' }),
          exception({ id: 'CVE-2026-0003', class: 'unfixed' }),
        ],
      },
      today,
    );
    expect(problems.join(' ')).toMatch(/reason must say why/);
    expect(problems.join(' ')).toMatch(/longer than 90 days/);
    expect(problems.join(' ')).toMatch(/either an "id" or "class"/);
  });

  it('turns HIGH and CRITICAL red and only counts the rest', () => {
    const result = evaluateTrivy(
      [trivyFinding(), trivyFinding({ id: 'CVE-2', severity: 'MEDIUM' })],
      [],
      today,
    );
    expect(result.blocking).toHaveLength(1);
    expect(result.reported).toHaveLength(1);
  });

  it('excepts by id, and an expired exception is red again', () => {
    const fresh = evaluateTrivy([trivyFinding()], [exception()], today);
    expect(fresh.excepted).toHaveLength(1);
    const later = evaluateTrivy([trivyFinding()], [exception()], '2027-02-01');
    expect(later.expired).toHaveLength(1);
  });

  it('covers unfixed vulnerabilities of one target by class, never fixable ones', () => {
    const byClass = exception({ id: undefined, class: 'unfixed', type: 'debian' });
    const unfixed = trivyFinding({ fixed: '' });
    const fixable = trivyFinding({ id: 'CVE-3' });
    const otherType = trivyFinding({ id: 'CVE-4', fixed: '', type: 'python-pkg' });
    const result = evaluateTrivy([unfixed, fixable, otherType], [byClass], today);
    expect(result.excepted.map((entry) => entry.finding)).toEqual([unfixed]);
    expect(result.blocking).toEqual([fixable, otherType]);
  });

  it('leaves the pnpm lockfile to the dependency advisory gate', () => {
    const result = evaluateTrivy([trivyFinding({ target: 'pnpm-lock.yaml' })], [], today);
    expect(result.blocking).toEqual([]);
    expect(result.deferred[0]?.gate).toBe('scripts/check-dependency-audit.mjs');
  });

  it('reads vulnerabilities and failed misconfigurations out of Trivy’s report', () => {
    const findings = findingsFromTrivy(
      {
        Results: [
          {
            Target: 'deploy/systemd/exocortex-api.service.json',
            Type: 'json',
            Misconfigurations: [
              { ID: 'EXO-UNIT-002', Severity: 'HIGH', Message: 'm', Status: 'FAIL' },
              { ID: 'EXO-UNIT-005', Severity: 'MEDIUM', Message: 'ok', Status: 'PASS' },
            ],
          },
          {
            Target: 'pnpm-lock.yaml',
            Type: 'pnpm',
            Vulnerabilities: [
              { VulnerabilityID: 'CVE-1', PkgName: 'p', InstalledVersion: '1', Severity: 'HIGH' },
            ],
          },
        ],
      },
      (target) => target.replace(/\.json$/, ''),
    );
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'misconfiguration',
        id: 'EXO-UNIT-002',
        target: 'deploy/systemd/exocortex-api.service',
      }),
      expect.objectContaining({ kind: 'vulnerability', id: 'CVE-1', fixed: '' }),
    ]);
  });
});
