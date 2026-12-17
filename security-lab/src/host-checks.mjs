/**
 * The pure parts of `scripts/host-checks.mjs`, here so the unit tests can
 * hold them to what they promise without a lab running.
 */
import { createHash } from 'node:crypto';

/**
 * Keys whose lab value is a public constant rather than configuration that
 * could have come from somewhere: `production` is in every deployment's
 * `.env`, and finding it in the lab's proves nothing. Everything not listed
 * here is compared, so a new secret is compared without anybody adding it.
 */
export const NON_SECRET_KEYS = new Set([
  'NODE_ENV',
  'LOG_LEVEL',
  'AI_PROVIDER',
  'NEXT_TELEMETRY_DISABLED',
  'S3_FORCE_PATH_STYLE',
  'SMTP_HOST',
  'SMTP_PORT',
  'HOME',
  'EXOCORTEX_WEB_DIST_DIR',
]);

/**
 * Values shorter than this are not compared: `true`, `3211` and `info`
 * occur in any configuration, and no secret is that short (the schemas
 * require 32 characters for every key they check).
 */
export const MIN_COMPARED_LENGTH = 8;

/** The containers that run application code from the read-only checkout. */
export const APPLICATION_CONTAINERS = ['api', 'web', 'worker', 'collaboration'];

/**
 * `KEY=value` lines into a map, the way dotenv reads them: `#` comments and
 * blank lines skipped, one pair of surrounding quotes removed.
 *
 * @param {string} source
 * @returns {Map<string, string>}
 */
export function parseEnvFile(source) {
  const values = new Map();
  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (match === null) continue;
    let value = match[2].trim();
    const quote = value.charAt(0);
    if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

/**
 * SHA-256 digests of the values long enough to mean something. Values only:
 * which key held a value is no part of the comparison, so a secret that moved
 * to another variable name is still found.
 *
 * @param {Map<string, string>} values
 * @returns {Set<string>}
 */
export function digestsOf(values) {
  const digests = new Set();
  for (const value of values.values()) {
    if (value.length < MIN_COMPARED_LENGTH) continue;
    digests.add(createHash('sha256').update(value).digest('hex'));
  }
  return digests;
}

const escapeXml = (text) =>
  text.replace(
    /[<>&'"]/g,
    (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char],
  );

/**
 * A JUnit file of the shape CI systems read: one suite, one case per check.
 *
 * @param {string} suite
 * @param {{ name: string, status: 'passed' | 'failed' | 'skipped', message: string }[]} results
 */
export function toJunit(suite, results) {
  const failures = results.filter((result) => result.status === 'failed').length;
  const skipped = results.filter((result) => result.status === 'skipped').length;
  const cases = results.map((result) => {
    const open = `    <testcase classname="${escapeXml(suite)}" name="${escapeXml(result.name)}">`;
    if (result.status === 'failed') {
      return `${open}\n      <failure message="${escapeXml(result.message)}"/>\n    </testcase>`;
    }
    if (result.status === 'skipped') {
      return `${open}\n      <skipped message="${escapeXml(result.message)}"/>\n    </testcase>`;
    }
    return `${open}\n      <system-out>${escapeXml(result.message)}</system-out>\n    </testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites tests="${results.length}" failures="${failures}" skipped="${skipped}">`,
    `  <testsuite name="${escapeXml(suite)}" tests="${results.length}" failures="${failures}" skipped="${skipped}">`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}
