#!/usr/bin/env node
/**
 * The release suite's report (stage 3b of issue #181).
 *
 *   node security-lab/scripts/release-report.mjs <reports dir> <started-at> \
 *        <commit> <dirty 0|1> <artefacts commit> <step=status,...>
 *
 * Called by `lab.sh release` after the lab is down again. Reads the four
 * parts' reports, writes `release/release.json` and `release/release.md`,
 * and exits non-zero unless the release suite is green (`src/release.mjs`
 * says what that takes).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { gatherRelease, releaseMarkdown } from '../src/release.mjs';

const [dir, startedAt, sha, dirty, artefacts, statuses] = process.argv.slice(2);
if (statuses === undefined) {
  console.error(
    'Usage: release-report.mjs <reports dir> <started-at> <commit> <dirty 0|1> <artefacts commit> <step=status,...>',
  );
  process.exit(2);
}

const readJson = (name) => {
  const path = join(dir, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};

const exitStatus = Object.fromEntries(
  statuses
    .split(',')
    .filter((entry) => entry.includes('='))
    .map((entry) => {
      const [step, status] = entry.split('=');
      return [step, Number(status)];
    }),
);

const release = gatherRelease({
  startedAt,
  finishedAt: new Date().toISOString(),
  commit: { sha, dirty: dirty === '1', artefacts: artefacts === '' ? null : artefacts },
  exitStatus,
  staticReport: readJson('static/static.json'),
  sandboxReport: readJson('sandbox/sandbox.json'),
  suiteReport: readJson('report.json'),
  zapReport: readJson('zap/zap-summary.json'),
});

const out = join(dir, 'release');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);
writeFileSync(join(out, 'release.md'), releaseMarkdown(release));

for (const part of release.parts) {
  const mark = { green: '✓', red: '✗', 'not run': '–' }[part.verdict];
  console.log(`${mark} ${part.title}${part.why.length > 0 ? `: ${part.why.join('; ')}` : ''}`);
}
console.log(
  `release suite: ${release.verdict}${release.releasable ? ', valid for a launch approval' : `, not valid for a launch approval (${release.reasonsNotReleasable.join('; ')})`}`,
);
process.exit(release.verdict === 'green' ? 0 : 1);
