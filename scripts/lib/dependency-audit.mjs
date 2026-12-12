/**
 * The decisions behind the dependency audit gate (issue #219), kept apart from
 * the scanner calls so `scripts/gates.test.ts` can prove each of them without
 * waiting on a registry.
 *
 * A finding is one advisory on one package, in one scope:
 *
 *   prod  reached through `dependencies` or `optionalDependencies` of a
 *         workspace package, which is what the deployment installs and runs.
 *   dev   reached only through `devDependencies`, or a separate tool such as
 *         the Firefox harness. It runs on a developer machine, the CI runner
 *         and the build step of the deployment host, never in a served process.
 *
 * What turns the gate red:
 *
 *   critical, in either scope. A critical advisory is also what GitHub files a
 *            compromised release under (malware), and a compromised build tool
 *            runs on the deployment host with the deployer's rights.
 *   high,    in prod.
 *
 * A high advisory on a dev-only package is printed and counted, not red: it
 * describes input the attacker would have to get into the build, and blocking a
 * security deploy on a linter's regular expression would only teach people to
 * write exceptions without reading them. Moderate and low are counted.
 *
 * An exception names one advisory on one package, says why, and expires. An
 * expired exception that still matches is red again; one that no longer
 * matches is printed as removable, never red, so the update that fixed it
 * (a Dependabot pull request cannot edit this file) still passes.
 */

export const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];

/** The longest an exception may run before somebody has to look again. */
export const MAX_EXCEPTION_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;

/** True when the severity in the scope turns the gate red. */
export function isBlocking(severity, scope) {
  return severity === 'critical' || (severity === 'high' && scope === 'prod');
}

function parseDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) ? null : time;
}

/**
 * Checks the exceptions file. Returns the problems as sentences; an empty list
 * means every entry is well formed.
 */
export function validateExceptions(document, today) {
  const problems = [];
  if (!document || typeof document !== 'object' || !Array.isArray(document.exceptions)) {
    return ['The file needs an "exceptions" array (it may be empty).'];
  }
  const todayTime = parseDate(today);
  const seen = new Set();
  document.exceptions.forEach((entry, index) => {
    const at = `exceptions[${index}]`;
    if (!entry || typeof entry !== 'object') {
      problems.push(`${at} is not an object.`);
      return;
    }
    if (typeof entry.advisory !== 'string' || !GHSA.test(entry.advisory)) {
      problems.push(`${at}.advisory must be a GHSA id (GHSA-xxxx-xxxx-xxxx).`);
    }
    if (typeof entry.package !== 'string' || entry.package.length === 0) {
      problems.push(`${at}.package must name the affected package.`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20) {
      problems.push(`${at}.reason must say why (at least a sentence).`);
    }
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
    const key = `${entry.advisory} ${entry.package}`;
    if (seen.has(key)) problems.push(`${at} repeats ${key}.`);
    seen.add(key);
  });
  return problems;
}

/**
 * Sorts the findings into what is red, what an exception covers, what is only
 * reported, and which exceptions match nothing any more.
 *
 * @param findings   [{ advisory, package, versions, severity, scope, source, title }]
 * @param exceptions the validated `exceptions` array
 * @param today      YYYY-MM-DD
 */
export function evaluate(findings, exceptions, today) {
  const todayTime = parseDate(today);
  const used = new Set();
  const blocking = [];
  const excepted = [];
  const expired = [];
  const reported = [];
  for (const finding of findings) {
    if (!isBlocking(finding.severity, finding.scope)) {
      reported.push(finding);
      continue;
    }
    const exception = exceptions.find(
      (entry) => entry.advisory === finding.advisory && entry.package === finding.package,
    );
    if (!exception) {
      blocking.push(finding);
      continue;
    }
    used.add(exception);
    if (parseDate(exception.expires) < todayTime) {
      expired.push({ finding, exception });
    } else {
      excepted.push({ finding, exception });
    }
  }
  const unused = exceptions.filter((entry) => !used.has(entry));
  return { blocking, excepted, expired, reported, unused };
}

/** Reads `pnpm audit --json` into findings of one scope. */
export function findingsFromPnpm(report, scope, source) {
  const findings = [];
  for (const advisory of Object.values(report.advisories ?? {})) {
    findings.push({
      advisory: advisory.github_advisory_id ?? String(advisory.id),
      package: advisory.module_name,
      versions: [...new Set((advisory.findings ?? []).map((finding) => finding.version))],
      severity: advisory.severity,
      scope,
      source,
      title: advisory.title ?? '',
    });
  }
  return findings;
}

/** Reads `npm audit --json` (npm 7 and later) into findings of one scope. */
export function findingsFromNpm(report, scope, source) {
  const findings = [];
  for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      // A string names another package whose advisory is listed on its own.
      if (typeof via !== 'object' || via === null) continue;
      const advisory = /GHSA(-[0-9a-z]{4}){3}/i.exec(via.url ?? '')?.[0] ?? String(via.source);
      findings.push({
        advisory,
        package: via.name,
        versions: [via.range],
        severity: via.severity,
        scope,
        source,
        title: via.title ?? '',
      });
    }
  }
  return findings;
}

/** One line per finding, the same in the log and in the test output. */
export function describeFinding(finding) {
  const versions = finding.versions.filter(Boolean).join(', ');
  return `${finding.severity} ${finding.package}${versions ? `@${versions}` : ''} ${finding.advisory} (${finding.scope}, ${finding.source})`;
}
