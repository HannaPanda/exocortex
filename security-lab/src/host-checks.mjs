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

/**
 * The values of `values` that occur in at least one of `texts`, which is read
 * lazily and stops as soon as every value has been found. Plain substring
 * search: a configuration value inlined into a bundle is a literal there.
 *
 * @param {Iterable<string>} values
 * @param {Iterable<string>} texts
 * @returns {Set<string>}
 */
export function valuesOccurring(values, texts) {
  const left = new Set(values);
  const found = new Set();
  if (left.size === 0) return found;
  for (const text of texts) {
    for (const value of left) {
      if (text.includes(value)) {
        found.add(value);
        left.delete(value);
      }
    }
    if (left.size === 0) break;
  }
  return found;
}

/**
 * The production values the lab's web build must not contain: every value
 * long enough to mean something, of a key that is no public constant, and
 * not a literal of the source the build is made from (`https://exocortex.app`
 * is a placeholder in the settings, and the database name is the product's
 * name; finding those in a bundle proves nothing about where it was built).
 *
 * @param {Map<string, string>} production
 * @param {Iterable<string>} sourceTexts
 * @returns {Set<string>}
 */
export function telltaleValues(production, sourceTexts) {
  const candidates = new Set(
    [...production]
      .filter(([key, value]) => !NON_SECRET_KEYS.has(key) && value.length >= MIN_COMPARED_LENGTH)
      .map(([, value]) => value),
  );
  const inSource = valuesOccurring(candidates, sourceTexts);
  return new Set([...candidates].filter((value) => !inSource.has(value)));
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
