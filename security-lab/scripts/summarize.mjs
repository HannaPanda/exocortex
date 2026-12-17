#!/usr/bin/env node
/**
 * One report out of the two halves of a lab run (issue #181).
 *
 *   node security-lab/scripts/summarize.mjs security-lab/reports
 *
 * Reads `host-checks.json`, Playwright's `suite.json` and the broker's
 * `sandbox/sandbox.json`, writes
 * `report.json` (machine-readable, one entry per case, plus the coverage map)
 * and `summary.md` (for a person). The JUnit files beside them stay as the
 * two halves wrote them, for whatever reads JUnit.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { COVERAGE } from '../src/coverage.mjs';
import { classOf, flattenPlaywright } from '../src/report.mjs';

const dir = process.argv[2];
if (dir === undefined) {
  console.error('Usage: node security-lab/scripts/summarize.mjs <report directory>');
  process.exit(2);
}

const readJson = (name) => {
  const path = join(dir, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};

const host = readJson('host-checks.json');
const suite = readJson('suite.json');
// The static checks run before the lab comes up (lab.sh static) and leave
// their verdict in static/; the report carries it when there is one.
const staticChecks = readJson('static/static.json');
// ZAP (stage 3a) runs against a lab that is up (lab.sh zap) and leaves its
// verdict in zap/; carried the same way.
const zap = readJson('zap/zap-summary.json');
// The broker's check (#180, stage 3b) runs on the host while the lab is down
// (lab.sh sandbox) and leaves its cases in sandbox/. They are cases of the
// suite like the host checks, filed under #180, with the time they ran.
const sandbox = readJson('sandbox/sandbox.json');

const cases = [
  ...(host ?? []).map((result) => ({
    class: 'isolation',
    source: 'host',
    title: result.name,
    status: result.status,
    note: result.message,
  })),
  ...(sandbox?.results ?? []).map((result) => ({
    class: 'issue-180',
    source: 'sandbox',
    title: result.name,
    status: result.status,
    note: `${result.message} (sandbox check, ${sandbox.mode}, ${sandbox.generatedAt})`,
  })),
  ...(suite === null ? [] : flattenPlaywright(suite)).map((entry) => ({
    class: classOf(entry.file, entry.title),
    source: 'suite',
    title: entry.title,
    status: entry.status,
    note: entry.note,
  })),
];

const missing = [];
if (host === null) missing.push('host checks (host-checks.json)');
if (suite === null) missing.push('suite (suite.json)');
if (sandbox === null) missing.push('sandbox check (sandbox/sandbox.json, `lab.sh sandbox`)');

const count = (status) => cases.filter((entry) => entry.status === status).length;
const totals = {
  cases: cases.length,
  passed: count('passed'),
  failed: count('failed'),
  skipped: count('skipped'),
  flaky: count('flaky'),
};

const classes = COVERAGE.map((entry) => {
  const own = cases.filter((item) => item.class === entry.id);
  const failed = own.filter((item) => item.status === 'failed').length;
  const passed = own.filter((item) => item.status === 'passed').length;
  const status =
    failed > 0 ? 'failed' : passed > 0 ? 'passed' : own.length > 0 ? 'skipped' : 'not run';
  return { ...entry, status, cases: own.length, passed, failed };
});

const staticSummary =
  staticChecks === null
    ? null
    : {
        generatedAt: staticChecks.generatedAt,
        verdict: staticChecks.verdict,
        mode: staticChecks.mode,
        semgrep: {
          findings: staticChecks.semgrep.findings,
          red: staticChecks.semgrep.blocking.length,
          accepted: staticChecks.semgrep.accepted,
        },
        trivy: {
          decided: staticChecks.trivy.decided,
          red: staticChecks.trivy.blocking.length + staticChecks.trivy.expired.length,
          excepted: staticChecks.trivy.excepted,
          deferred: staticChecks.trivy.deferred.length,
        },
        problems: staticChecks.problems.length,
      };

const zapSummary =
  zap === null
    ? null
    : {
        generatedAt: zap.generatedAt,
        verdict: zap.verdict,
        mode: zap.mode,
        counts: zap.counts,
        problems: zap.problems.length,
      };

writeFileSync(
  join(dir, 'report.json'),
  `${JSON.stringify({ generatedAt: new Date().toISOString(), totals, missing, classes, cases, static: staticSummary, zap: zapSummary }, null, 2)}\n`,
);

const mark = { passed: '✅', failed: '❌', skipped: '⏭️', flaky: '⚠️', 'not run': '⬜' };
const lines = [
  '# Security lab: report',
  '',
  `Generated ${new Date().toISOString()}. ${totals.cases} cases: ${totals.passed} passed, ${totals.failed} failed, ${totals.skipped} skipped${totals.flaky > 0 ? `, ${totals.flaky} flaky` : ''}.`,
  '',
];
if (missing.length > 0) {
  lines.push(`**Incomplete:** no result from ${missing.join(' and ')}.`, '');
}
if (staticSummary !== null) {
  lines.push(
    '## Static checks',
    '',
    `${staticSummary.verdict === 'green' ? '✅' : '❌'} ${staticSummary.generatedAt}, mode \`${staticSummary.mode}\`: Semgrep ${staticSummary.semgrep.red} red of ${staticSummary.semgrep.findings} (${staticSummary.semgrep.accepted} in the baseline); Trivy ${staticSummary.trivy.red} red, ${staticSummary.trivy.excepted} excepted, ${staticSummary.trivy.deferred} left to the dependency advisory gate. Details: \`static/static.md\`.`,
    '',
  );
}
if (zapSummary !== null) {
  const { byRisk, byStatus } = zapSummary.counts;
  lines.push(
    '## OWASP ZAP',
    '',
    `${zapSummary.verdict === 'green' ? '✅' : '❌'} ${zapSummary.generatedAt}, mode \`${zapSummary.mode}\`: ${byRisk.high} high, ${byRisk.medium} medium, ${byRisk.low} low, ${byRisk.info} informational; ${byStatus.red} red, ${byStatus.excepted} excepted. Details: \`zap/zap-summary.md\`.`,
    '',
  );
}
lines.push(
  '## By class',
  '',
  '| | Class | Stage | Lab cases | Also covered by |',
  '| --- | --- | --- | --- | --- |',
  ...classes.map(
    (entry) =>
      `| ${mark[entry.status]} | ${entry.title} | ${entry.stage} | ${entry.passed}/${entry.cases} | ${entry.elsewhere.map((file) => `\`${file}\``).join('<br>') || '—'} |`,
  ),
  '',
  '## Cases',
  '',
  '| | Class | Case | Note |',
  '| --- | --- | --- | --- |',
  ...cases.map(
    (entry) =>
      `| ${mark[entry.status]} | ${entry.class} | ${entry.title.replaceAll('|', '\\|')} | ${(entry.note ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')} |`,
  ),
  '',
);
writeFileSync(join(dir, 'summary.md'), lines.join('\n'));
console.log(
  `report: ${totals.passed} passed, ${totals.failed} failed, ${totals.skipped} skipped of ${totals.cases}`,
);
