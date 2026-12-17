/**
 * What the static checks decide (issue #181, stage 2), kept apart from the
 * scanner calls so the unit tests can prove every decision without Docker.
 *
 * Two tools, two lists of accepted findings:
 *
 *   Semgrep   `security-lab/semgrep/baseline.json`. A finding of severity
 *             ERROR or WARNING is red unless an entry names its rule and file
 *             (and, optionally, the line's text) and says why. INFO is
 *             counted. Entries carry the day they were reviewed; they do not
 *             expire, because a reviewed pattern stays what it was until the
 *             line changes, and a changed line no longer matches its entry.
 *
 *   Trivy     `security-lab/trivy/exceptions.json`. Only HIGH and CRITICAL
 *             count; below that a finding is reported. A vulnerability with a
 *             fixed version, and every misconfiguration, is red unless an
 *             exception names it. A vulnerability without a fix is red unless
 *             an exception names it or a class exception covers the target
 *             (`"class": "unfixed"`, optionally one package type). Every
 *             exception says why, when it was added and when it expires, at
 *             most 90 days later, after the pattern of `.dependency-audit.json`.
 *
 * One deferral: a vulnerability in `pnpm-lock.yaml` is decided by the
 * dependency advisory gate in build.sh (scripts/check-dependency-audit.mjs),
 * which knows production from development scope and has its own exceptions.
 * Trivy's view of the same lockfile is printed beside it, never red twice.
 *
 * An entry or exception that matches nothing any more is reported as
 * removable, never red, so the change that fixed a finding still passes.
 */

export const MAX_EXCEPTION_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Semgrep severities that turn the static checks red. */
export const SEMGREP_BLOCKING = new Set(['ERROR', 'WARNING']);

/** Trivy severities that are decided at all; everything else is counted. */
export const TRIVY_DECIDED = new Set(['HIGH', 'CRITICAL']);

/** Targets whose vulnerabilities another gate decides, and which one. */
export const DEFERRED_TARGETS = {
  'pnpm-lock.yaml': 'scripts/check-dependency-audit.mjs',
};

function parseDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) ? null : time;
}

function checkReason(entry, at, problems) {
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20) {
    problems.push(`${at}.reason must say why (at least a sentence).`);
  }
}

/** The rule id as the baseline writes it: the last segment of Semgrep's check_id. */
export function ruleIdOf(checkId) {
  return checkId.split('.').pop() ?? checkId;
}

/**
 * @param {any} document the parsed baseline.json
 * @param {string} today YYYY-MM-DD
 * @returns {string[]} problems; empty when every entry is well formed
 */
export function validateBaseline(document, today) {
  if (!document || typeof document !== 'object' || !Array.isArray(document.entries)) {
    return ['The baseline needs an "entries" array (it may be empty).'];
  }
  const problems = [];
  const todayTime = parseDate(today);
  const seen = new Set();
  document.entries.forEach((entry, index) => {
    const at = `entries[${index}]`;
    if (!entry || typeof entry !== 'object') {
      problems.push(`${at} is not an object.`);
      return;
    }
    if (typeof entry.rule !== 'string' || entry.rule.length === 0) {
      problems.push(`${at}.rule must name the rule id.`);
    }
    if (typeof entry.path !== 'string' || entry.path.length === 0 || entry.path.startsWith('/')) {
      problems.push(`${at}.path must be a repository-relative file.`);
    }
    if (entry.line !== undefined && (typeof entry.line !== 'string' || entry.line.trim() === '')) {
      problems.push(`${at}.line, when given, is the matched line's text.`);
    }
    checkReason(entry, at, problems);
    const reviewed = parseDate(entry.reviewed);
    if (reviewed === null) problems.push(`${at}.reviewed must be a date (YYYY-MM-DD).`);
    else if (todayTime !== null && reviewed > todayTime) {
      problems.push(`${at}.reviewed lies in the future.`);
    }
    const key = `${entry.rule} ${entry.path} ${entry.line ?? '*'}`;
    if (seen.has(key)) problems.push(`${at} repeats ${key}.`);
    seen.add(key);
  });
  return problems;
}

/**
 * @typedef {object} SemgrepFinding
 * @property {string} rule      rule id (last segment)
 * @property {'project' | 'public'} origin
 * @property {string} path      repository-relative
 * @property {number} line
 * @property {string} text      the trimmed text of the line the match starts on
 * @property {string} severity  ERROR | WARNING | INFO
 * @property {string} message
 */

/**
 * @param {SemgrepFinding[]} findings
 * @param {any[]} entries the validated baseline entries
 */
export function evaluateSemgrep(findings, entries) {
  const used = new Set();
  const blocking = [];
  const accepted = [];
  const reported = [];
  for (const finding of findings) {
    const entry =
      entries.find(
        (candidate) =>
          candidate.rule === finding.rule &&
          candidate.path === finding.path &&
          candidate.line !== undefined &&
          candidate.line.trim() === finding.text,
      ) ??
      entries.find(
        (candidate) =>
          candidate.rule === finding.rule &&
          candidate.path === finding.path &&
          candidate.line === undefined,
      );
    if (entry) {
      used.add(entry);
      accepted.push({ finding, entry });
    } else if (SEMGREP_BLOCKING.has(finding.severity)) {
      blocking.push(finding);
    } else {
      reported.push(finding);
    }
  }
  const unused = entries.filter((entry) => !used.has(entry));
  return { blocking, accepted, reported, unused };
}

/** An exception's two dates: added in the past, expiring within the limit. */
function checkExpiry(entry, at, todayTime, problems) {
  const added = parseDate(entry.added);
  const expires = parseDate(entry.expires);
  if (added === null) problems.push(`${at}.added must be a date (YYYY-MM-DD).`);
  if (expires === null) problems.push(`${at}.expires must be a date (YYYY-MM-DD).`);
  if (added !== null && todayTime !== null && added > todayTime) {
    problems.push(`${at}.added lies in the future.`);
  }
  if (added !== null && expires !== null) {
    if (expires <= added) problems.push(`${at}.expires must come after added.`);
    if (expires - added > MAX_EXCEPTION_DAYS * DAY_MS) {
      problems.push(`${at} runs longer than ${MAX_EXCEPTION_DAYS} days; look again instead.`);
    }
  }
}

/**
 * @param {any} document the parsed exceptions.json
 * @param {string} today YYYY-MM-DD
 * @returns {string[]}
 */
export function validateTrivyExceptions(document, today) {
  if (!document || typeof document !== 'object' || !Array.isArray(document.exceptions)) {
    return ['The file needs an "exceptions" array (it may be empty).'];
  }
  const problems = [];
  const todayTime = parseDate(today);
  const seen = new Set();
  document.exceptions.forEach((entry, index) => {
    const at = `exceptions[${index}]`;
    if (!entry || typeof entry !== 'object') {
      problems.push(`${at} is not an object.`);
      return;
    }
    const byId = typeof entry.id === 'string' && entry.id.length > 0;
    const byClass = entry.class === 'unfixed';
    if (byId === byClass) {
      problems.push(`${at} needs either an "id" or "class": "unfixed", not both.`);
    }
    if (typeof entry.target !== 'string' || entry.target.length === 0) {
      problems.push(`${at}.target must name the scanned target (a file or image:<reference>).`);
    }
    if (byClass && entry.package !== undefined) {
      problems.push(
        `${at}: a class exception covers a target, not a package; name the id instead.`,
      );
    }
    checkReason(entry, at, problems);
    checkExpiry(entry, at, todayTime, problems);
    const key = `${entry.id ?? entry.class} ${entry.target} ${entry.package ?? ''} ${entry.type ?? ''}`;
    if (seen.has(key)) problems.push(`${at} repeats ${key}.`);
    seen.add(key);
  });
  return problems;
}

/**
 * @typedef {object} TrivyFinding
 * @property {'vulnerability' | 'misconfiguration'} kind
 * @property {string} id         CVE-…, GHSA-…, DS-…, EXO-…
 * @property {string} target     repository path, or image:<reference>
 * @property {string} type       debian, ubuntu, pnpm, pip, python-pkg, dockerfile, yaml, json …
 * @property {string} [package]
 * @property {string} [installed]
 * @property {string} [fixed]    empty when there is no fixed version
 * @property {string} severity   CRITICAL | HIGH | MEDIUM | LOW | UNKNOWN
 * @property {string} title
 */

function matchesById(entry, finding) {
  return (
    entry.id === finding.id &&
    entry.target === finding.target &&
    (entry.package === undefined || entry.package === finding.package)
  );
}

function matchesByClass(entry, finding) {
  return (
    entry.class === 'unfixed' &&
    finding.kind === 'vulnerability' &&
    !finding.fixed &&
    entry.target === finding.target &&
    (entry.type === undefined || entry.type === finding.type)
  );
}

/**
 * @param {TrivyFinding[]} findings
 * @param {any[]} exceptions the validated exceptions
 * @param {string} today YYYY-MM-DD
 */
export function evaluateTrivy(findings, exceptions, today) {
  const todayTime = parseDate(today) ?? Date.now();
  const used = new Set();
  const blocking = [];
  const excepted = [];
  const expired = [];
  const deferred = [];
  const reported = [];
  for (const finding of findings) {
    if (finding.kind === 'vulnerability' && finding.target in DEFERRED_TARGETS) {
      deferred.push({ finding, gate: DEFERRED_TARGETS[finding.target] });
      continue;
    }
    if (!TRIVY_DECIDED.has(finding.severity)) {
      reported.push(finding);
      continue;
    }
    const exception =
      exceptions.find((entry) => matchesById(entry, finding)) ??
      exceptions.find((entry) => matchesByClass(entry, finding));
    if (!exception) {
      blocking.push(finding);
      continue;
    }
    used.add(exception);
    if ((parseDate(exception.expires) ?? 0) < todayTime) expired.push({ finding, exception });
    else excepted.push({ finding, exception });
  }
  const unused = exceptions.filter((entry) => !used.has(entry));
  return { blocking, excepted, expired, deferred, reported, unused };
}

/**
 * Trivy's JSON report as flat findings. `targetOf` maps Trivy's own target
 * names (paths below the scan root, an archive name) to what the report and
 * the exceptions call them.
 *
 * @param {any} report
 * @param {(target: string) => string} targetOf
 * @returns {TrivyFinding[]}
 */
export function findingsFromTrivy(report, targetOf) {
  const findings = [];
  for (const result of report?.Results ?? []) {
    const target = targetOf(result.Target ?? '');
    for (const vulnerability of result.Vulnerabilities ?? []) {
      findings.push({
        kind: 'vulnerability',
        id: vulnerability.VulnerabilityID,
        target,
        type: result.Type ?? '',
        package: vulnerability.PkgName,
        installed: vulnerability.InstalledVersion,
        fixed: vulnerability.FixedVersion ?? '',
        severity: vulnerability.Severity ?? 'UNKNOWN',
        title: vulnerability.Title ?? '',
      });
    }
    for (const misconfiguration of result.Misconfigurations ?? []) {
      if (misconfiguration.Status !== undefined && misconfiguration.Status !== 'FAIL') continue;
      findings.push({
        kind: 'misconfiguration',
        id: misconfiguration.ID ?? misconfiguration.AVDID,
        target,
        type: result.Type ?? '',
        severity: misconfiguration.Severity ?? 'UNKNOWN',
        title: misconfiguration.Message || misconfiguration.Title || '',
      });
    }
  }
  return findings;
}

/**
 * Semgrep's JSON report as flat findings. `lineOf(path, line)` returns the
 * text of a line, so an entry can name a line by what it says rather than by
 * a number that moves with every edit above it.
 *
 * @param {any} report
 * @param {(path: string, line: number) => string} lineOf
 * @returns {SemgrepFinding[]}
 */
export function findingsFromSemgrep(report, lineOf) {
  return (report?.results ?? []).map((result) => {
    const path = String(result.path).replace(/^(\.\/|\/src\/)/, '');
    return {
      rule: ruleIdOf(result.check_id),
      origin: /(^|\.)exo-/.test(ruleIdOf(result.check_id)) ? 'project' : 'public',
      path,
      line: result.start?.line ?? 0,
      text: lineOf(path, result.start?.line ?? 0).trim(),
      severity: result.extra?.severity ?? 'INFO',
      message: String(result.extra?.message ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
    };
  });
}
