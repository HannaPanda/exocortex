#!/usr/bin/env node
/**
 * The verdict and the report of a static run (issue #181, stage 2).
 *
 *   node security-lab/scripts/static-report.mjs <repository root> <report directory>
 *
 * Reads what `lab.sh static` left in the report directory -- Semgrep's JSON,
 * Trivy's JSON per scan, `run.json` with the mode, the tools, the database
 * date and the durations -- applies the baseline and the exceptions
 * (`src/static-policy.mjs`), and writes `static.json` (machine-readable) and
 * `static.md` (for a person). The SARIF files beside them stay as the tools
 * wrote them, for whatever reads SARIF.
 *
 * Exit 0 => nothing red. Exit 1 => a finding nobody accepted, an expired
 * exception, a broken baseline or exceptions file, a rule or check that no
 * longer fires on its fixture, or a scan that did not produce its report.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  evaluateSemgrep,
  evaluateTrivy,
  findingsFromSemgrep,
  findingsFromTrivy,
  validateBaseline,
  validateTrivyExceptions,
} from '../src/static-policy.mjs';

const [root, dir] = process.argv.slice(2);
if (root === undefined || dir === undefined) {
  console.error(
    'Usage: node security-lab/scripts/static-report.mjs <repository root> <report dir>',
  );
  process.exit(2);
}

const today = new Date().toISOString().slice(0, 10);
const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const run = readJson(join(dir, 'run.json')) ?? {};
const problems = [];

// --- Semgrep ----------------------------------------------------------------------
const baselineFile = 'security-lab/semgrep/baseline.json';
const baseline = readJson(join(root, baselineFile)) ?? { entries: [] };
for (const problem of validateBaseline(baseline, today))
  problems.push(`${baselineFile}: ${problem}`);

const fileCache = new Map();
const lineOf = (path, line) => {
  if (!fileCache.has(path)) {
    const absolute = join(root, path);
    fileCache.set(path, existsSync(absolute) ? readFileSync(absolute, 'utf8').split('\n') : []);
  }
  return fileCache.get(path)[line - 1] ?? '';
};

const semgrepReport = readJson(join(dir, 'semgrep.json'));
if (semgrepReport === null) problems.push('Semgrep left no report (semgrep.json).');
const semgrepFindings = findingsFromSemgrep(semgrepReport, lineOf);
const semgrep = evaluateSemgrep(semgrepFindings, baseline.entries ?? []);
const semgrepErrors = (semgrepReport?.errors ?? []).map((error) => ({
  type: Array.isArray(error.type) ? error.type[0] : String(error.type),
  level: error.level ?? 'error',
  path: error.path ?? null,
  rule: error.rule_id ?? null,
}));
// A partly parsed file is scanned as far as it parses, and counted; a rule
// that does not load is a check that silently stopped running.
for (const error of semgrepErrors.filter((entry) => /Rule|Invalid|Pattern/i.test(entry.type))) {
  problems.push(`Semgrep could not run a rule: ${error.type} ${error.rule ?? ''}`.trim());
}
if (run.semgrepTests !== 'passed') {
  problems.push('A project rule no longer behaves as its fixture says (semgrep --test).');
}

// --- Trivy ------------------------------------------------------------------------
const exceptionsFile = 'security-lab/trivy/exceptions.json';
const exceptions = readJson(join(root, exceptionsFile)) ?? { exceptions: [] };
for (const problem of validateTrivyExceptions(exceptions, today)) {
  problems.push(`${exceptionsFile}: ${problem}`);
}

const trivyFindings = [];
const scans = [];
const scan = (file, label, targetOf) => {
  const report = readJson(join(dir, file));
  if (report === null) {
    problems.push(`Trivy left no report for ${label} (${file}).`);
    return;
  }
  const found = findingsFromTrivy(report, targetOf);
  scans.push({ label, file, findings: found.length });
  trivyFindings.push(...found);
};
scan('trivy-deps.json', 'dependencies', (target) => target);
scan('trivy-config.json', 'configuration', (target) => target.replace(/\.json$/, ''));
for (const image of run.images?.scanned ?? []) {
  scan(`trivy-image-${image.slug}.json`, `image ${image.ref}`, () => `image:${image.ref}`);
}
for (const ref of run.images?.missing ?? []) {
  if (run.mode === 'release')
    problems.push(`Image ${ref} is not on this machine; a release scans it.`);
}
const trivy = evaluateTrivy(trivyFindings, exceptions.exceptions ?? [], today);

// Every custom check has to fire on its fixture, or it reports success on a
// question it no longer asks.
const declaredChecks = readdirSync(join(root, 'security-lab/trivy/checks'))
  .filter((name) => name.endsWith('.rego'))
  .flatMap((name) => [
    ...readFileSync(join(root, 'security-lab/trivy/checks', name), 'utf8').matchAll(
      /^#\s+id:\s+(EXO-[A-Z]+-\d+)\s*$/gm,
    ),
  ])
  .map((match) => match[1]);
const fixtureReport = readJson(join(dir, 'trivy-fixtures.json'));
const fired = new Set(
  findingsFromTrivy(fixtureReport, (target) => target).map((entry) => entry.id),
);
const silent = declaredChecks.filter((id) => !fired.has(id));
if (fixtureReport === null) problems.push('Trivy left no report for the check fixtures.');
else if (silent.length > 0) {
  problems.push(`Checks that no longer fire on their fixture: ${silent.join(', ')}.`);
}

// --- Verdict ----------------------------------------------------------------------
const red =
  problems.length > 0 ||
  semgrep.blocking.length > 0 ||
  trivy.blocking.length > 0 ||
  trivy.expired.length > 0;

const bySeverity = (list, key = 'severity') =>
  list.reduce((counts, item) => {
    const severity = (item.finding ?? item)[key];
    counts[severity] = (counts[severity] ?? 0) + 1;
    return counts;
  }, /** @type {Record<string, number>} */ ({}));

const summary = {
  generatedAt: new Date().toISOString(),
  verdict: red ? 'red' : 'green',
  mode: run.mode ?? 'unknown',
  tools: run.tools ?? {},
  database: run.database ?? null,
  durations: run.durations ?? {},
  problems,
  semgrep: {
    findings: semgrepFindings.length,
    bySeverity: bySeverity(semgrepFindings),
    blocking: semgrep.blocking,
    accepted: semgrep.accepted.length,
    reported: semgrep.reported,
    unusedEntries: semgrep.unused,
    parseErrors: semgrepErrors.filter((entry) => !/Rule|Invalid|Pattern/i.test(entry.type)).length,
    fixtures: run.semgrepTests ?? 'not run',
  },
  trivy: {
    scans,
    images: run.images ?? { scanned: [], missing: [] },
    decided: bySeverity(
      trivyFindings.filter((entry) => entry.severity in { HIGH: 1, CRITICAL: 1 }),
    ),
    blocking: trivy.blocking,
    expired: trivy.expired,
    excepted: trivy.excepted.length,
    deferred: trivy.deferred.map(({ finding, gate }) => ({ ...finding, gate })),
    reported: bySeverity(trivy.reported),
    unusedExceptions: trivy.unused,
    checks: { declared: declaredChecks.length, silent },
  },
};
writeFileSync(join(dir, 'static.json'), `${JSON.stringify(summary, null, 2)}\n`);

// --- For a person -----------------------------------------------------------------
const cell = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
const counts = (record) =>
  Object.entries(record)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(', ') || 'none';
const seconds = Object.entries(summary.durations)
  .map(([step, value]) => `${step} ${value} s`)
  .join(', ');
const lines = [
  '# Security lab: static checks',
  '',
  `Generated ${summary.generatedAt}, mode \`${summary.mode}\`. Verdict: **${summary.verdict}**.`,
  '',
  `Tools: ${
    Object.values(summary.tools)
      .map((tool) => `\`${tool}\``)
      .join(', ') || 'unknown'
  }.`,
  `Vulnerability database: updated ${summary.database?.UpdatedAt ?? 'unknown'}, downloaded ${summary.database?.DownloadedAt ?? 'unknown'}.`,
  seconds === '' ? '' : `Durations: ${seconds}.`,
  '',
];
if (problems.length > 0) {
  lines.push('## Problems', '', ...problems.map((problem) => `- ${problem}`), '');
}
lines.push(
  '## Semgrep',
  '',
  `${semgrepFindings.length} findings (${counts(summary.semgrep.bySeverity)}): ${semgrep.blocking.length} red, ${semgrep.accepted.length} accepted in the baseline, ${semgrep.reported.length} reported. Fixtures: ${summary.semgrep.fixtures}. Files parsed only in part: ${summary.semgrep.parseErrors}.`,
  '',
);
if (semgrep.blocking.length > 0) {
  lines.push(
    '| Rule | Severity | Where | What |',
    '| --- | --- | --- | --- |',
    ...semgrep.blocking.map(
      (finding) =>
        `| ${finding.rule} | ${finding.severity} | \`${finding.path}:${finding.line}\` | ${cell(finding.message)} |`,
    ),
    '',
  );
}
if (semgrep.unused.length > 0) {
  lines.push(
    'Baseline entries that match nothing any more (remove them):',
    '',
    ...semgrep.unused.map(
      (entry) => `- ${entry.rule} in \`${entry.path}\` ${entry.line ? `(\`${entry.line}\`)` : ''}`,
    ),
    '',
  );
}
lines.push(
  '## Trivy',
  '',
  ...scans.map((entry) => `- ${entry.label}: ${entry.findings} findings`),
  ...(summary.trivy.images.missing ?? []).map(
    (ref) => `- image ${ref}: not on this machine, not scanned`,
  ),
  '',
  `HIGH and CRITICAL: ${counts(summary.trivy.decided)}; ${trivy.blocking.length} red, ${trivy.expired.length} under an expired exception, ${trivy.excepted.length} excepted, ${trivy.deferred.length} decided by the dependency advisory gate. Below HIGH: ${counts(summary.trivy.reported)}.`,
  '',
);
const trivyRows = [
  ...trivy.blocking.map((finding) => ({ finding, state: 'red' })),
  ...trivy.expired.map(({ finding }) => ({ finding, state: 'expired exception' })),
];
if (trivyRows.length > 0) {
  lines.push(
    '| State | Id | Severity | Target | Package | Fixed in |',
    '| --- | --- | --- | --- | --- | --- |',
    ...trivyRows.map(
      ({ finding, state }) =>
        `| ${state} | ${finding.id} | ${finding.severity} | \`${finding.target}\` | ${cell(finding.package ?? '')} ${cell(finding.installed ?? '')} | ${cell(finding.fixed || '—')} |`,
    ),
    '',
  );
}
if (trivy.deferred.length > 0) {
  lines.push(
    'Vulnerabilities in the pnpm lockfile, decided by `scripts/check-dependency-audit.mjs`:',
    '',
    ...trivy.deferred.map(
      ({ finding }) =>
        `- ${finding.severity} ${finding.package}@${finding.installed} ${finding.id}`,
    ),
    '',
  );
}
if (trivy.unused.length > 0) {
  lines.push(
    'Exceptions that match nothing any more (remove them):',
    '',
    ...trivy.unused.map((entry) => `- ${entry.id ?? entry.class} on \`${entry.target}\``),
    '',
  );
}
writeFileSync(join(dir, 'static.md'), lines.join('\n'));

console.log(
  `static: ${summary.verdict}. Semgrep ${semgrep.blocking.length} red of ${semgrepFindings.length}; Trivy ${trivy.blocking.length + trivy.expired.length} red of ${trivyFindings.length}; ${problems.length} problems.`,
);
for (const problem of problems) console.error(`  ✗ ${problem}`);
for (const finding of semgrep.blocking) {
  console.error(`  ✗ semgrep ${finding.rule} ${finding.path}:${finding.line}`);
}
for (const finding of [...trivy.blocking, ...trivy.expired.map((entry) => entry.finding)]) {
  console.error(
    `  ✗ trivy ${finding.severity} ${finding.id} ${finding.target} ${finding.package ?? ''}`,
  );
}
process.exit(red ? 1 : 0);
