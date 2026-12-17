/**
 * OWASP ZAP against the lab (issue #181, stage 3a): the plan it runs and the
 * verdict on what it found. The pure half, so the unit tests can hold it
 * without ZAP; `scripts/zap-plan.mjs` and `scripts/zap-report.mjs` are the
 * command-line halves `lab.sh zap` calls.
 *
 * ZAP runs as a container in the gateway's network namespace, like the
 * runner: its one target is the lab's origin, and it has no route anywhere
 * else. The plan is ZAP's Automation Framework format, written as JSON
 * (which is YAML too, so nothing has to be installed to write it).
 */
import { LAB_ORIGIN } from './lab-constants.mjs';

/** Risk codes in ZAP's traditional JSON report. */
export const RISKS = { 0: 'info', 1: 'low', 2: 'medium', 3: 'high' };

/** From medium up a finding is red unless an exception names it. */
export const RED_FROM = 2;

/** At most this far ahead may an exception expire, as in trivy/exceptions.json. */
export const MAX_EXCEPTION_DAYS = 90;

/** The lab's origin as a regular expression, the form ZAP's contexts and rules take. */
const ORIGIN_PATTERN = LAB_ORIGIN.replaceAll('.', '\\.');

/**
 * Paths the scan never touches: ending its own session would leave the rest
 * of the run unauthenticated, and nothing else here is worth that.
 */
export const EXCLUDED_PATHS = ['/api/auth/sign-out', '/api/auth/revoke-', '/api/me/sessions'].map(
  (path) => `${ORIGIN_PATTERN}${path}.*`,
);

/**
 * The plan. `mode` is `baseline` (passive: spider, the API's own OpenAPI
 * definition, the seed addresses, passive rules) or `active`, which adds the
 * active scanner and is only ever asked for explicitly (`lab.sh zap --active`
 * with `SECURITY_LAB_ZAP_ACTIVE=1`).
 *
 * The session rides on a replacer rule: every request ZAP sends to the lab
 * carries the cookie in `LAB_ZAP_COOKIE`, read by ZAP from its environment
 * (`${…}` in a plan is an environment variable), so the plan file never
 * holds it.
 *
 * @param {{ mode: 'baseline' | 'active', seeds: string[], outDir: string }} options
 */
export function buildPlan({ mode, seeds, outDir }) {
  if (mode !== 'baseline' && mode !== 'active') throw new Error(`Unknown ZAP mode ${String(mode)}`);
  for (const seed of seeds) {
    if (!seed.startsWith(`${LAB_ORIGIN}/`)) throw new Error(`A seed outside the lab: ${seed}`);
  }
  const jobs = [
    {
      type: 'replacer',
      parameters: { deleteAllRules: true },
      rules: [
        {
          description: 'the lab session (synthetic, from the environment)',
          url: `${ORIGIN_PATTERN}/.*`,
          matchType: 'req_header',
          matchString: 'Cookie',
          matchRegex: false,
          replacementString: '${LAB_ZAP_COOKIE}',
        },
      ],
    },
    {
      type: 'requestor',
      requests: seeds.map((url) => ({ url, method: 'GET' })),
    },
    {
      // The API's own description of its routes, fetched by zap-prepare.mjs
      // with the session, completed where ZAP's importer refuses it
      // (`declarePathParameters`) and handed over as a file beside the plan.
      type: 'openapi',
      parameters: { apiFile: '/plan/openapi.json', targetUrl: LAB_ORIGIN, context: 'lab' },
    },
    {
      type: 'spider',
      parameters: {
        context: 'lab',
        url: `${LAB_ORIGIN}/`,
        maxDuration: 2,
        maxDepth: 5,
        postForm: false,
        logoutAvoidance: true,
        threadCount: 2,
      },
    },
    { type: 'passiveScan-wait', parameters: { maxDuration: 5 } },
  ];
  if (mode === 'active') {
    jobs.push({
      type: 'activeScan',
      parameters: {
        context: 'lab',
        maxRuleDurationInMins: 2,
        maxScanDurationInMins: 10,
        threadPerHost: 2,
        maxAlertsPerRule: 10,
      },
    });
    jobs.push({ type: 'passiveScan-wait', parameters: { maxDuration: 5 } });
  }
  for (const [template, file] of [
    ['traditional-json', 'zap'],
    ['traditional-md', 'zap'],
  ]) {
    jobs.push({
      type: 'report',
      parameters: {
        template,
        reportDir: outDir,
        reportFile: file,
        reportTitle: `eXocortex security lab, ZAP ${mode}`,
      },
    });
  }
  return {
    env: {
      contexts: [
        {
          name: 'lab',
          urls: [LAB_ORIGIN],
          includePaths: [`${ORIGIN_PATTERN}.*`],
          excludePaths: EXCLUDED_PATHS,
        },
      ],
      parameters: { failOnError: false, failOnWarning: false, progressToStdout: true },
    },
    jobs,
  };
}

/**
 * @typedef {object} ZapException
 * @property {string} pluginId   the ZAP rule id the alert comes from
 * @property {string} [url]      a regular expression the alert's address must match; all when absent
 * @property {string} reason
 * @property {string} added      YYYY-MM-DD
 * @property {string} expires    YYYY-MM-DD, at most MAX_EXCEPTION_DAYS after `added`
 */

const DAY = 24 * 60 * 60 * 1000;

/**
 * Problems with the exception list itself: a missing reason, a date that is
 * not one, an expiry too far ahead or already past.
 *
 * @param {ZapException[]} exceptions
 * @param {Date} today
 */
export function exceptionProblems(exceptions, today) {
  const problems = [];
  for (const [index, entry] of exceptions.entries()) {
    const label = `exception ${index + 1} (rule ${entry.pluginId ?? '?'})`;
    if (typeof entry.pluginId !== 'string' || !/^\d+$/.test(entry.pluginId))
      problems.push(`${label}: pluginId must be a rule id`);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20)
      problems.push(`${label}: needs a reason`);
    const added = Date.parse(entry.added);
    const expires = Date.parse(entry.expires);
    if (Number.isNaN(added) || Number.isNaN(expires)) {
      problems.push(`${label}: added and expires must be dates`);
      continue;
    }
    if (expires - added > MAX_EXCEPTION_DAYS * DAY)
      problems.push(`${label}: expires more than ${MAX_EXCEPTION_DAYS} days after it was added`);
    if (expires < today.getTime()) problems.push(`${label}: expired on ${entry.expires}`);
  }
  return problems;
}

/**
 * ZAP's traditional JSON report, flattened to one entry per alert and
 * address, each decided: red, excepted (and by which entry), or counted.
 *
 * @param {{ site?: { alerts?: { pluginid: string, name: string, riskcode: string, instances?: { uri: string, method: string }[] }[] }[] }} report
 * @param {ZapException[]} exceptions
 */
export function decide(report, exceptions) {
  const findings = [];
  for (const site of report.site ?? []) {
    for (const alert of site.alerts ?? []) {
      const risk = Number(alert.riskcode);
      const instances = alert.instances?.length ? alert.instances : [{ uri: '', method: '' }];
      for (const instance of instances) {
        const exception = exceptions.find(
          (entry) =>
            entry.pluginId === String(alert.pluginid) &&
            (entry.url === undefined || new RegExp(entry.url).test(instance.uri)),
        );
        findings.push({
          pluginId: String(alert.pluginid),
          name: alert.name,
          risk: RISKS[risk] ?? 'info',
          uri: instance.uri,
          method: instance.method,
          status: risk >= RED_FROM ? (exception === undefined ? 'red' : 'excepted') : 'counted',
          reason: exception?.reason ?? null,
        });
      }
    }
  }
  const unused = exceptions.filter(
    (entry) =>
      !findings.some(
        (finding) =>
          finding.status === 'excepted' &&
          finding.pluginId === entry.pluginId &&
          (entry.url === undefined || new RegExp(entry.url).test(finding.uri)),
      ),
  );
  return { findings, unused };
}

/** Counts by risk and by status, for the summary and report.json. */
export function countFindings(findings) {
  const byRisk = { high: 0, medium: 0, low: 0, info: 0 };
  const byStatus = { red: 0, excepted: 0, counted: 0 };
  const alerts = new Set();
  for (const finding of findings) {
    byRisk[finding.risk] += 1;
    byStatus[finding.status] += 1;
    alerts.add(`${finding.pluginId}:${finding.risk}`);
  }
  return { instances: findings.length, alerts: alerts.size, byRisk, byStatus };
}

const OPERATIONS = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head'];

/**
 * Declares every path parameter an operation of the API's OpenAPI document
 * uses without declaring it, as a required string, and says how many it
 * added. ZAP's importer refuses the whole document over one of them, and the
 * scan is worth more with the API's 300 routes in it than without; the
 * document itself is the API's, and the count goes into the report so the gap
 * stays visible rather than repaired in silence.
 *
 * @param {{ paths?: Record<string, Record<string, unknown>> }} document changed in place
 * @returns {number}
 */
export function declarePathParameters(document) {
  let added = 0;
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    const names = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    if (names.length === 0) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of OPERATIONS) {
      const operation = item[method];
      if (operation === undefined || operation === null || typeof operation !== 'object') continue;
      const own = Array.isArray(operation.parameters) ? operation.parameters : [];
      for (const name of names) {
        const declared = [...shared, ...own].some(
          (parameter) => parameter?.in === 'path' && parameter?.name === name,
        );
        if (declared) continue;
        own.push({ name, in: 'path', required: true, schema: { type: 'string' } });
        added += 1;
      }
      operation.parameters = own;
    }
  }
  return added;
}
