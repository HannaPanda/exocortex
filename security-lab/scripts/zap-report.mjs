#!/usr/bin/env node
/**
 * The verdict on a ZAP run (issue #181, stage 3a).
 *
 *   node security-lab/scripts/zap-report.mjs <report dir> <exceptions file>
 *
 * Reads ZAP's own `zap.json` and `run.json` (mode, exit status, duration,
 * the pinned image) from the report directory, decides every alert of medium
 * risk and above against `zap/exceptions.json`, and writes `zap-summary.json`
 * (machine-readable, the shape the release suite of stage 3b will gather)
 * and `zap-summary.md` (for a person) beside them. Exits non-zero when
 * something is red, the exception list is broken, or ZAP left no report.
 *
 * Addresses only, never a request or a response body: ZAP's own reports
 * beside these carry the evidence, and they stay in the gitignored report
 * directory.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { countFindings, decide, exceptionProblems, RED_FROM, RISKS } from '../src/zap.mjs';

const [reportDir, exceptionsPath] = process.argv.slice(2);
if (reportDir === undefined || exceptionsPath === undefined) {
  console.error('Usage: node security-lab/scripts/zap-report.mjs <report dir> <exceptions file>');
  process.exit(2);
}

const run = existsSync(`${reportDir}/run.json`)
  ? JSON.parse(readFileSync(`${reportDir}/run.json`, 'utf8'))
  : {};
const prepare = existsSync(`${reportDir}/prepare.json`)
  ? JSON.parse(readFileSync(`${reportDir}/prepare.json`, 'utf8'))
  : {};
const { exceptions } = JSON.parse(readFileSync(exceptionsPath, 'utf8'));
const problems = exceptionProblems(exceptions, new Date());

let decided = { findings: [], unused: [] };
if (existsSync(`${reportDir}/zap.json`)) {
  decided = decide(JSON.parse(readFileSync(`${reportDir}/zap.json`, 'utf8')), exceptions);
} else {
  problems.push('ZAP left no report (zap.json); its output above says why');
}
const counts = countFindings(decided.findings);
const red = decided.findings.filter((finding) => finding.status === 'red');
const verdict = red.length === 0 && problems.length === 0 ? 'green' : 'red';

const summary = {
  tool: 'zap',
  generatedAt: new Date().toISOString(),
  verdict,
  mode: run.mode ?? null,
  image: run.image ?? null,
  exitStatus: run.exitStatus ?? null,
  durationSeconds: run.durationSeconds ?? null,
  threshold: RISKS[RED_FROM],
  seeds: prepare.seeds ?? null,
  openapiPaths: prepare.openapiPaths ?? null,
  repairedPathParameters: prepare.repairedPathParameters ?? null,
  counts,
  problems,
  unusedExceptions: decided.unused.map((entry) => ({ pluginId: entry.pluginId, url: entry.url })),
  findings: decided.findings,
};
writeFileSync(`${reportDir}/zap-summary.json`, `${JSON.stringify(summary, null, 2)}\n`);

/** One row per rule and status, with how many addresses and one example. */
function grouped(findings) {
  const rows = new Map();
  for (const finding of findings) {
    const key = `${finding.status}|${finding.risk}|${finding.pluginId}`;
    const row = rows.get(key) ?? { ...finding, addresses: 0 };
    row.addresses += 1;
    rows.set(key, row);
  }
  const order = { red: 0, excepted: 1, counted: 2 };
  const riskOrder = { high: 0, medium: 1, low: 2, info: 3 };
  return [...rows.values()].sort(
    (a, b) => order[a.status] - order[b.status] || riskOrder[a.risk] - riskOrder[b.risk],
  );
}

const mark = { red: '❌', excepted: '⚪', counted: '·' };
const lines = [
  '# OWASP ZAP against the security lab',
  '',
  `**Verdict: ${verdict === 'green' ? 'green ✅' : 'red ❌'}**, mode \`${summary.mode ?? '?'}\`, ` +
    `ZAP exit status ${summary.exitStatus ?? '?'}, ${summary.durationSeconds ?? '?'} s.`,
  '',
  `Image: \`${summary.image ?? '?'}\`. Target: the lab only, from the gateway's network namespace.`,
  '',
  `Started from ${summary.seeds ?? '?'} addresses, the spider and the API's OpenAPI document ` +
    `(${summary.openapiPaths ?? '?'} paths; ${summary.repairedPathParameters ?? '?'} path parameters ` +
    'the document uses without declaring them were declared for the importer).',
  '',
  `${counts.alerts} alert types on ${counts.instances} addresses: ` +
    `${counts.byRisk.high} high, ${counts.byRisk.medium} medium, ${counts.byRisk.low} low, ` +
    `${counts.byRisk.info} informational. From ${summary.threshold} up: ` +
    `${counts.byStatus.red} red, ${counts.byStatus.excepted} excepted (security-lab/zap/exceptions.json).`,
  '',
];
if (problems.length > 0) {
  lines.push('## Problems', '', ...problems.map((problem) => `- ${problem}`), '');
}
lines.push(
  '## Alerts',
  '',
  '| | Risk | Rule | Name | Addresses | Example | Reason |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...grouped(decided.findings).map(
    (row) =>
      `| ${mark[row.status]} | ${row.risk} | ${row.pluginId} | ${row.name} | ${row.addresses} | ` +
      `\`${row.method} ${row.uri}\` | ${row.reason ?? ''} |`,
  ),
  '',
);
if (decided.unused.length > 0) {
  lines.push(
    '## Exceptions that matched nothing',
    '',
    ...decided.unused.map(
      (entry) => `- rule ${entry.pluginId}${entry.url ? ` (${entry.url})` : ''}`,
    ),
    '',
  );
}
writeFileSync(`${reportDir}/zap-summary.md`, lines.join('\n'));

console.log(
  `zap: ${verdict}, ${counts.alerts} alert types, ${counts.byStatus.red} red, ${counts.byStatus.excepted} excepted`,
);
process.exit(verdict === 'green' ? 0 : 1);
