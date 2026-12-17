/**
 * Reading Playwright's JSON report into flat cases, and sorting each into a
 * class of `coverage.mjs`. Pure, so the unit tests can feed it a report.
 */
import { COVERAGE } from './coverage.mjs';

/**
 * @typedef {object} FlatCase
 * @property {string} file
 * @property {string} title  the describe titles and the test title, joined
 * @property {'passed' | 'failed' | 'skipped' | 'flaky'} status
 * @property {string | null} note  a skip reason, the first line of an error, or an annotation
 */

const STATUS = { expected: 'passed', unexpected: 'failed', skipped: 'skipped', flaky: 'flaky' };

/**
 * @param {any} report Playwright's JSON reporter output
 * @returns {FlatCase[]}
 */
export function flattenPlaywright(report) {
  /** @type {FlatCase[]} */
  const cases = [];
  const walk = (suite, titles, file) => {
    const here = suite.file ?? file;
    const path = suite.title && suite.title !== here ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const status = STATUS[test.status] ?? 'failed';
        const annotations = [...(test.annotations ?? []), ...(spec.annotations ?? [])];
        const skip = annotations.find((annotation) => annotation.type === 'skip');
        const other = annotations.find((annotation) => annotation.type !== 'skip');
        const error = (test.results ?? [])
          .flatMap((result) => result.errors ?? [])
          .map((entry) => String(entry.message ?? '').split('\n')[0])
          .find((line) => line.length > 0);
        cases.push({
          file: here,
          title: [...path, spec.title].join(' › '),
          status,
          note:
            status === 'failed'
              ? (error ?? null)
              : (skip?.description ?? (other ? `${other.type}: ${other.description}` : null)),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, path, here);
  };
  for (const suite of report.suites ?? []) walk(suite, [], suite.file);
  return cases;
}

/**
 * The class a case belongs to: a regression case names its issue in its
 * title (`#177 …`), every other case belongs to the class whose spec file it
 * is in.
 *
 * @param {string} file
 * @param {string} title
 */
export function classOf(file, title) {
  const issue = /#(17[7-9]|180)\b/.exec(title);
  if (issue !== null) return `issue-${issue[1]}`;
  const name = file.split('/').pop();
  const owner = COVERAGE.find((entry) => entry.lab.includes(name));
  return owner?.id ?? 'unclassified';
}
