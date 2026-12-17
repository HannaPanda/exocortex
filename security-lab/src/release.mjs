/**
 * The release suite's verdict (stage 3b of issue #181): the four parts'
 * reports gathered into one, for one commit.
 *
 * Pure, so `release.test.ts` can feed it reports. `scripts/release-report.mjs`
 * reads the files and writes what this returns.
 *
 * A part counts only when it ran in this release run (its report is newer
 * than the run's start), in the mode the release needs, and to its end. A
 * report that is missing, older, or from the PR mode is "not run", and "not
 * run" is red: a release suite that skipped a part has not shown what it is
 * for.
 */

/** @typedef {'green' | 'red' | 'not run'} PartVerdict */

/**
 * @typedef {object} ReleaseInput
 * @property {string} startedAt  ISO time the release run began
 * @property {string} finishedAt
 * @property {{ sha: string, dirty: boolean, artefacts: string | null }} commit
 *   `artefacts` is the commit the build's artefacts belong to (`.build-marker`)
 * @property {Record<string, number>} exitStatus  each step's exit status, by step
 * @property {any} staticReport   static/static.json
 * @property {any} sandboxReport  sandbox/sandbox.json
 * @property {any} suiteReport    report.json
 * @property {any} zapReport      zap/zap-summary.json
 */

/** @param {any} report @param {string} startedAt */
const fresh = (report, startedAt) =>
  report !== null &&
  report !== undefined &&
  typeof report.generatedAt === 'string' &&
  report.generatedAt >= startedAt;

/**
 * @typedef {object} Part
 * @property {string} id
 * @property {string} title
 * @property {PartVerdict} verdict
 * @property {string[]} why
 * @property {Record<string, string | number>} numbers
 */

/**
 * A part's verdict from its report's own verdict and the reasons found
 * against it. A report that is not from this run makes it "not run".
 *
 * @param {boolean} ran
 * @param {boolean} ownGreen
 * @param {string[]} why
 * @returns {PartVerdict}
 */
const verdictOf = (ran, ownGreen, why) =>
  !ran ? 'not run' : ownGreen && why.length === 0 ? 'green' : 'red';

/**
 * Counts of one status among entries.
 *
 * @param {{ status: string }[]} entries
 */
const counter = (entries) => (/** @type {string} */ status) =>
  entries.filter((entry) => entry.status === status).length;

/** @param {ReleaseInput} input @returns {Part} */
function staticPart(input) {
  const report = input.staticReport;
  const ran = fresh(report, input.startedAt);
  const why = ran ? [] : ['no static report from this run'];
  /** @type {Part['numbers']} */
  let numbers = {};
  if (ran) {
    if (report.mode !== 'release') why.push(`mode ${report.mode}, not release`);
    if (report.verdict !== 'green') why.push('the static checks are red');
    if ((input.exitStatus.static ?? 1) !== 0)
      why.push(`lab.sh static ended with ${input.exitStatus.static}`);
    const decided = report.trivy.decided ?? {};
    numbers = {
      semgrepFindings: report.semgrep.findings,
      semgrepRed: report.semgrep.blocking.length,
      semgrepAccepted: report.semgrep.accepted,
      trivyHigh: decided.HIGH ?? 0,
      trivyCritical: decided.CRITICAL ?? 0,
      trivyRed: report.trivy.blocking.length + report.trivy.expired.length,
      trivyExcepted: report.trivy.excepted,
      trivyLeftToAuditGate: report.trivy.deferred.length,
      imagesScanned: report.trivy.images.scanned.length,
      imagesMissing: report.trivy.images.missing.length,
      problems: report.problems.length,
    };
  }
  return {
    id: 'static',
    title: 'Semgrep and Trivy (`static --release`)',
    verdict: verdictOf(ran, true, why),
    why,
    numbers,
  };
}

/** @param {ReleaseInput} input @returns {Part} */
function sandboxPart(input) {
  const report = input.sandboxReport;
  const ran = fresh(report, input.startedAt);
  const why = ran ? [] : ['no sandbox report from this run'];
  /** @type {Part['numbers']} */
  let numbers = {};
  if (ran) {
    const count = counter(report.results);
    if (report.mode !== 'release') why.push(`mode ${report.mode}, not release`);
    if (report.verdict !== 'green') why.push('the sandbox check is red');
    if (count('skipped') > 0) why.push(`${count('skipped')} case(s) skipped`);
    numbers = {
      cases: report.results.length,
      passed: count('passed'),
      failed: count('failed'),
      skipped: count('skipped'),
    };
  }
  return {
    id: 'sandbox',
    title: 'Container broker, #180 (`sandbox --release`)',
    verdict: verdictOf(ran, true, why),
    why,
    numbers,
  };
}

/** @param {ReleaseInput} input @returns {Part} */
function suitePart(input) {
  const report = input.suiteReport;
  const { exitStatus } = input;
  const ran = (exitStatus.up ?? 1) === 0 && fresh(report, input.startedAt);
  const why = [];
  if ((exitStatus.up ?? 1) !== 0)
    why.push(`the lab did not come up (lab.sh up ended with ${exitStatus.up})`);
  /** @type {Part['numbers']} */
  let numbers = {};
  if (!ran) why.push('no suite report from this run');
  else {
    // The broker's cases are in report.json too (summarize.mjs files them
    // under #180); here they are the sandbox part's, not counted twice.
    const own = report.cases.filter((entry) => entry.source !== 'sandbox');
    const count = counter(own);
    const incomplete = report.missing.filter((entry) => !entry.startsWith('sandbox'));
    if (incomplete.length > 0) why.push(`incomplete: ${incomplete.join(', ')}`);
    if (count('failed') > 0) why.push(`${count('failed')} case(s) failed`);
    if (count('flaky') > 0) why.push(`${count('flaky')} case(s) flaky`);
    if ((exitStatus.test ?? 1) !== 0) why.push(`lab.sh test ended with ${exitStatus.test}`);
    numbers = {
      cases: own.length,
      passed: count('passed'),
      failed: count('failed'),
      skipped: count('skipped'),
      flaky: count('flaky'),
      hostChecks: own.filter((entry) => entry.source === 'host').length,
    };
  }
  return {
    id: 'suite',
    title: 'PR suite against the lab (`test`)',
    verdict: verdictOf(ran, true, why),
    why,
    numbers,
  };
}

/** @param {ReleaseInput} input @returns {Part} */
function zapPart(input) {
  const report = input.zapReport;
  const ran = fresh(report, input.startedAt);
  const why = ran ? [] : ['no ZAP report from this run'];
  /** @type {Part['numbers']} */
  let numbers = {};
  if (ran) {
    if (report.verdict !== 'green') why.push('ZAP is red');
    const { alerts, byRisk, byStatus } = report.counts;
    numbers = {
      mode: report.mode,
      alerts,
      high: byRisk.high,
      medium: byRisk.medium,
      low: byRisk.low,
      info: byRisk.info,
      red: byStatus.red,
      excepted: byStatus.excepted,
    };
  }
  return {
    id: 'zap',
    title: 'OWASP ZAP against the lab (`zap`)',
    verdict: verdictOf(ran, true, why),
    why,
    numbers,
  };
}

/**
 * @param {ReleaseInput} input
 */
export function gatherRelease(input) {
  const parts = [staticPart(input), sandboxPart(input), suitePart(input), zapPart(input)];
  const cleanUp = (input.exitStatus.down ?? 1) === 0;
  const verdict = parts.every((part) => part.verdict === 'green') && cleanUp ? 'green' : 'red';
  const { sha, dirty, artefacts } = input.commit;
  const reasonsNotReleasable = [];
  if (dirty) reasonsNotReleasable.push('the working tree had uncommitted changes');
  if (artefacts !== sha) reasonsNotReleasable.push('the build artefacts belong to another commit');
  if (verdict !== 'green') reasonsNotReleasable.push('the release suite is red');
  return {
    generatedAt: input.finishedAt,
    startedAt: input.startedAt,
    commit: { sha, dirty, artefacts, artefactsMatch: artefacts === sha },
    trivyDatabase: input.staticReport?.database ?? null,
    verdict,
    // Whether this run can stand for the commit in a launch approval
    // (docs/security-launch-checklist.md): green, on a clean tree, testing
    // artefacts built from that very commit.
    releasable: reasonsNotReleasable.length === 0,
    reasonsNotReleasable,
    leftNothingBehind: cleanUp,
    exitStatus: input.exitStatus,
    parts,
  };
}

const MARK = { green: '✅', red: '❌', 'not run': '⬜' };

/**
 * The same, for a person.
 *
 * @param {ReturnType<typeof gatherRelease>} release
 */
export function releaseMarkdown(release) {
  const database = release.trivyDatabase;
  const lines = [
    '# Security lab: release suite',
    '',
    `**Verdict: ${release.verdict === 'green' ? 'green ✅' : 'red ❌'}.** ${
      release.releasable
        ? 'Valid for this commit in a launch approval.'
        : `Not valid for a launch approval: ${release.reasonsNotReleasable.join('; ')}.`
    }`,
    '',
    `- Commit: \`${release.commit.sha}\`${release.commit.dirty ? ' (uncommitted changes)' : ''}`,
    `- Build artefacts: \`${release.commit.artefacts ?? 'unknown'}\`${release.commit.artefactsMatch ? '' : ' (not this commit)'}`,
    `- Run: ${release.startedAt} to ${release.generatedAt}`,
    `- Trivy database: ${database === null ? 'unknown' : `updated ${database.UpdatedAt}, downloaded ${database.DownloadedAt}`}`,
    `- Lab removed afterwards: ${release.leftNothingBehind ? 'yes' : 'no'}`,
    '',
    '| | Part | Numbers | Why not green |',
    '| --- | --- | --- | --- |',
    ...release.parts.map(
      (part) =>
        `| ${MARK[part.verdict]} | ${part.title} | ${
          Object.entries(part.numbers)
            .map(([key, value]) => `${key} ${String(value)}`)
            .join(', ') || '—'
        } | ${part.why.join('; ') || '—'} |`,
    ),
    '',
    'Details: `static/static.md`, `sandbox/sandbox.json`, `summary.md`, `zap/zap-summary.md`.',
    'Accepted findings (Semgrep baseline, Trivy and ZAP exceptions) are counted above and',
    'have to be reviewed in the approval, each with its reason and expiry',
    '(`docs/security-launch-checklist.md`).',
    '',
  ];
  return lines.join('\n');
}
