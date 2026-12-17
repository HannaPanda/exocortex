#!/usr/bin/env node
/**
 * Gate: no known critical or high advisory ships unhandled (issue #219).
 *
 * The resolved dependency tree is checked against the GitHub advisory database
 * through the registry's audit endpoint:
 *
 *   * `pnpm-lock.yaml`, the workspace, once for the production scope
 *     (`--prod`) and once for the development scope (`--dev`). The pnpm version
 *     is the one `packageManager` pins.
 *   * `e2e/firefox-harness/package-lock.json` with `npm audit
 *     --package-lock-only`; a test harness, so development scope throughout.
 *
 * Every other manifest or lockfile git tracks has to be named below with the
 * reason it is not scanned, or the gate is red: a new lockfile is a new way
 * for code to arrive, and a scan that silently does not cover it reports
 * success on a question it never asked.
 *
 * Severity and the exception process are decided in
 * `scripts/lib/dependency-audit.mjs`: critical anywhere and high in production
 * are red, everything else is reported. An exception is an entry in
 * `.dependency-audit.json` naming the advisory, the package, the reason, the
 * day it was added and the day it expires (at most 90 days later). The quieter
 * ways pnpm knows -- `auditConfig` in the workspace file, `--ignore` -- are
 * refused, because neither says why and neither expires.
 *
 * The advisory database is live on purpose: the same commit can go red
 * tomorrow, and the scheduled workflow (`.github/workflows/dependency-audit.yml`)
 * exists to find out. When the registry cannot be asked, the gate is red, not
 * skipped. Output names severity, package, version, advisory id and scope:
 * public facts. Whether and how an advisory is reachable in this deployment is
 * decided in private (docs/security.md, "Dependency advisories").
 *
 *   node scripts/check-dependency-audit.mjs            the gate
 *   node scripts/check-dependency-audit.mjs --all      also lists moderate and low
 *
 * Exit 0 => nothing red. Exit 1 => a finding, a bad exceptions file, an
 * unscanned lockfile, or a scan that could not run.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeFinding,
  evaluate,
  findingsFromNpm,
  findingsFromPnpm,
  MAX_EXCEPTION_DAYS,
  validateExceptions,
} from './lib/dependency-audit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXCEPTIONS_FILE = '.dependency-audit.json';
const listAll = process.argv.includes('--all');

const colour = !process.env.NO_COLOR;
const paint = (code, text) => (colour ? `\u001b[${code}m${text}\u001b[0m` : text);
const say = (text) => console.log(`${paint('0;36', '[dependency-audit]')} ${text}`);
const warn = (text) => console.log(paint('0;33', `[dependency-audit] ! ${text}`));
const red = (text) => console.error(paint('0;31', `[dependency-audit] ✗ ${text}`));

/** npm lockfiles outside the workspace that are scanned, all in dev scope. */
const NPM_LOCKFILES = ['e2e/firefox-harness/package-lock.json'];

/**
 * Manifests that are not scanned, each with the reason. A path here that no
 * longer exists is red, so the list cannot rot.
 */
const NOT_SCANNED = {
  'scripts/spikes/strands-376/package.json':
    'a spike harness without a lockfile; no build, test or deployment step installs it, and its README says to install it by hand in isolation',
  'e2e/firefox-harness/package.json': 'scanned through its package-lock.json',
  'deploy/stealth-fetch/requirements.txt':
    'installed only into the stealth-fetch image, built by hand on the host and reached over HTTP, never into apps/ or packages/; scanned by Trivy in the security lab’s static checks (pnpm security-lab:static, issue #181), findings in ADR-130 (issue #407)',
  'integrations/hermes-memory-provider/pyproject.toml':
    'declares no runtime dependencies (checked below); pytest is a development extra',
};

/** What counts as a manifest or lockfile, by file name. */
const MANIFEST =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|uv\.lock|go\.mod|Cargo\.toml|Gemfile(\.lock)?|composer\.json)$/;

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

let failed = false;
const fail = (text, hint) => {
  red(text);
  if (hint) console.error(`  → ${hint}`);
  failed = true;
};

// --- coverage: every manifest is scanned or excused ----------------------------
const workspaceGlobs = [
  '.',
  ...[
    ...readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8').matchAll(/^ {2}- '([^']+)'$/gm),
  ].map((match) => match[1]),
];
const inWorkspace = (directory) =>
  workspaceGlobs.some((glob) =>
    glob.endsWith('/*')
      ? directory.startsWith(glob.slice(0, -1)) && !directory.slice(glob.length - 1).includes('/')
      : directory === glob,
  );

const tracked = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .stdout.split('\0')
  .filter((path) => MANIFEST.test(path) && !path.includes('node_modules/'));
const uncovered = tracked.filter((path) => {
  const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (path === 'pnpm-lock.yaml') return false;
  if (name === 'package.json' && inWorkspace(directory)) return false;
  return !NPM_LOCKFILES.includes(path) && !(path in NOT_SCANNED);
});
if (uncovered.length > 0) {
  for (const path of uncovered) console.error(`    ${path}`);
  fail(
    'A manifest or lockfile that no scan covers.',
    'Scan it (NPM_LOCKFILES in scripts/check-dependency-audit.mjs) or name it in NOT_SCANNED with the reason nothing installs it.',
  );
}
for (const path of [...NPM_LOCKFILES, ...Object.keys(NOT_SCANNED)]) {
  if (!tracked.includes(path)) {
    fail(`${path} is listed in the gate but no longer exists.`, 'Remove it from the list.');
  }
}
const hermes = 'integrations/hermes-memory-provider/pyproject.toml';
if (tracked.includes(hermes)) {
  const declared = /^dependencies\s*=\s*\[([^\]]*)\]/m.exec(
    readFileSync(join(root, hermes), 'utf8'),
  );
  if (!declared || declared[1].trim() !== '') {
    fail(
      `${hermes} declares runtime dependencies now.`,
      'Lock them and add a scan for that lockfile here; the exemption only held while the list was empty.',
    );
  }
}

// --- the quiet exceptions are refused -------------------------------------------
for (const file of ['pnpm-workspace.yaml', 'package.json']) {
  if (/auditConfig|ignoreGhsas|ignoreCves/.test(readFileSync(join(root, file), 'utf8'))) {
    fail(
      `${file} carries an audit ignore list.`,
      `An exception is an entry in ${EXCEPTIONS_FILE} with a reason and an expiry date, never an ignore list pnpm reads silently.`,
    );
  }
}

// --- the exceptions file --------------------------------------------------------
const today = new Date().toISOString().slice(0, 10);
let exceptions = [];
try {
  const document = JSON.parse(readFileSync(join(root, EXCEPTIONS_FILE), 'utf8'));
  const problems = validateExceptions(document, today);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`    ${problem}`);
    fail(`${EXCEPTIONS_FILE} is not valid.`);
  } else {
    exceptions = document.exceptions;
  }
} catch (error) {
  fail(`${EXCEPTIONS_FILE} cannot be read: ${error.message}`);
}

// --- the scans ------------------------------------------------------------------
/** Runs one audit and returns its JSON, or marks the gate red and returns null. */
function audit(label, command, args, cwd) {
  const result = run(command, args, cwd);
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  const answered =
    report && (report.advisories !== undefined || report.vulnerabilities !== undefined);
  if (!answered) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(0, 5).join('\n    ');
    if (detail) console.error(`    ${detail}`);
    fail(
      `The ${label} audit could not run (exit ${result.status}).`,
      'Without an answer from the advisory database nothing is checked, so the gate is red. Restore the connection to the registry and run it again.',
    );
    return null;
  }
  return report;
}

const findings = [];
const prod = audit('workspace (prod)', 'pnpm', ['audit', '--prod', '--json']);
const dev = audit('workspace (dev)', 'pnpm', ['audit', '--dev', '--json']);
if (prod) findings.push(...findingsFromPnpm(prod, 'prod', 'pnpm-lock.yaml'));
if (dev) {
  const inProd = new Set(findings.map((finding) => `${finding.advisory} ${finding.package}`));
  findings.push(
    ...findingsFromPnpm(dev, 'dev', 'pnpm-lock.yaml').filter(
      (finding) => !inProd.has(`${finding.advisory} ${finding.package}`),
    ),
  );
}
for (const lockfile of NPM_LOCKFILES) {
  const directory = join(root, dirname(lockfile));
  const report = audit(lockfile, 'npm', ['audit', '--package-lock-only', '--json'], directory);
  if (report) findings.push(...findingsFromNpm(report, 'dev', lockfile));
}

// --- the verdict ----------------------------------------------------------------
const { blocking, excepted, expired, reported, unused } = evaluate(findings, exceptions, today);

const counts = {};
for (const finding of findings) {
  counts[`${finding.severity}/${finding.scope}`] =
    (counts[`${finding.severity}/${finding.scope}`] ?? 0) + 1;
}
say(
  `${findings.length} advisory finding(s): ${
    Object.entries(counts)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, count]) => `${count} ${key}`)
      .join(', ') || 'none'
  }.`,
);

for (const { finding, exception } of excepted) {
  say(`excepted until ${exception.expires}: ${describeFinding(finding)}`);
}
const reportedHigh = reported.filter((finding) => ['critical', 'high'].includes(finding.severity));
for (const finding of reportedHigh) warn(`reported, not blocking: ${describeFinding(finding)}`);
if (listAll) {
  for (const finding of reported.filter((entry) => !reportedHigh.includes(entry))) {
    say(`reported: ${describeFinding(finding)}`);
  }
}
for (const entry of unused) {
  warn(
    `exception ${entry.advisory} on ${entry.package} matches nothing any more; delete it from ${EXCEPTIONS_FILE}.`,
  );
}

if (blocking.length > 0 || expired.length > 0) {
  for (const finding of blocking) console.error(`    ${describeFinding(finding)}`);
  for (const { finding, exception } of expired) {
    console.error(`    ${describeFinding(finding)}  [exception expired ${exception.expires}]`);
  }
  fail(
    `${blocking.length + expired.length} critical or high finding(s) without a valid exception.`,
    [
      'Update the package: a patch or minor release inside the existing pins first (`pnpm update -r <package>`, then `pnpm audit --prod`).',
      `    If no fixed version can be taken yet, add an entry to ${EXCEPTIONS_FILE}:`,
      `    { "advisory": "GHSA-…", "package": "<name>", "added": "${today}", "expires": "<at most ${MAX_EXCEPTION_DAYS} days later>", "reason": "<why it cannot be fixed now>" }`,
      '    The reason names what blocks the fix (no release yet, a pinned parent). How the advisory could be reached here goes into a private advisory, never into this public file (docs/security.md, "Dependency advisories").',
    ].join('\n'),
  );
}

if (failed) process.exit(1);
console.log(
  paint(
    '0;32',
    `[dependency-audit] ✓ No unhandled critical or high advisory (${excepted.length} under a dated exception).`,
  ),
);
