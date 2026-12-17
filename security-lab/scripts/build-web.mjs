#!/usr/bin/env node
/**
 * Builds the web app for the lab's origin (issue #181, stage 3a), into
 * `apps/web/.next-lab`, and only when the source moved since the last one.
 *
 *   node security-lab/scripts/build-web.mjs [--force]
 *
 * Why a build of its own: `PUBLIC_API_URL` and `PUBLIC_COLLABORATION_URL` are
 * inlined into the browser bundle at build time (apps/web/next.config.ts), and
 * so is the Content Security Policy. The build `scripts/build.sh` leaves in
 * `apps/web/.next` carries the deployment's addresses: a browser in the lab
 * would open its realtime socket towards production. This one carries
 * `LAB_ORIGIN` and nothing else.
 *
 * What it never touches: `apps/web/.next`, which `scripts/deploy.sh` copies
 * into a release, and `.next-live` and `.next-releases`, which the web unit
 * serves. The output directory is a sibling of `.next`, at the same depth, so
 * the relative symlinks Turbopack writes for external packages stay valid
 * (deploy.sh step 5c explains why the depth matters).
 *
 * What it never reads: the deployment's configuration. `next build` loads
 * `apps/web/.env`, which is a symlink to the repository's `.env`, unless the
 * environment says the env files were processed already; the build runs with
 * an environment built from nothing but the lab's constants and that marker.
 * `scripts/host-checks.mjs` proves it afterwards: no value of the production
 * `.env` occurs in what this build wrote.
 *
 * `next build` rewrites `apps/web/next-env.d.ts` (and may extend
 * `tsconfig.json`) for the directory it builds into. Both are tracked and name
 * `.next`, so both are put back byte for byte, whatever happens.
 *
 * Runs inside the `build` memory budget (scripts/memory-scope.sh): a cold
 * `next build` takes about 2.8 GB, and it never runs beside the lab's
 * containers, because `lab.sh up` calls it before it starts them.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { LAB_ORIGIN, LAB_STORAGE_ENDPOINT, LAB_WEB_DIST_DIR } from '../src/lab-constants.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const webDir = `${root}apps/web`;
const distDir = `${webDir}/${LAB_WEB_DIST_DIR}`;
const markerPath = `${distDir}/LAB_BUILD`;
const force = process.argv.includes('--force');

/**
 * Bumped when this script changes what it builds, so an old directory is not
 * taken for a current one.
 */
const RECIPE = 1;

const git = (...args) => {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
};

/** The build's environment, from nothing: no variable of the caller is passed on unasked. */
const buildEnv = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: process.env.HOME ?? '/tmp',
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  // @next/env skips every env file once this is set: the repository's `.env`
  // (through the apps/web/.env symlink) is not loaded into the build.
  __NEXT_PROCESSED_ENV: 'true',
  EXOCORTEX_WEB_DIST_DIR: LAB_WEB_DIST_DIR,
  PUBLIC_API_URL: LAB_ORIGIN,
  PUBLIC_COLLABORATION_URL: `${LAB_ORIGIN.replace(/^http/, 'ws')}/collab`,
  APP_URL: LAB_ORIGIN,
  S3_ENDPOINT: LAB_STORAGE_ENDPOINT,
  S3_FORCE_PATH_STYLE: 'true',
};

/**
 * What the build depends on: the commit, every uncommitted change below
 * apps/web and packages (an untracked file too), the environment above and
 * the recipe. Equal key, equal build.
 */
function sourceKey() {
  const hash = createHash('sha256');
  hash.update(`recipe ${RECIPE}\n`);
  hash.update(git('rev-parse', 'HEAD'));
  hash.update(git('diff', 'HEAD', '--', 'apps/web', 'packages'));
  for (const file of git('ls-files', '--others', '--exclude-standard', '--', 'apps/web', 'packages')
    .split('\n')
    .filter((name) => name.length > 0)) {
    hash.update(`untracked ${file}\n`);
    hash.update(readFileSync(`${root}${file}`));
  }
  const { PATH: _path, HOME: _home, ...configuration } = buildEnv;
  hash.update(JSON.stringify(configuration, Object.keys(configuration).sort()));
  return hash.digest('hex');
}

const key = sourceKey();
if (!force && existsSync(`${distDir}/BUILD_ID`) && existsSync(markerPath)) {
  if (readFileSync(markerPath, 'utf8').trim() === key) {
    console.log(`✓ apps/web/${LAB_WEB_DIST_DIR} is current for ${LAB_ORIGIN}; not rebuilt.`);
    process.exit(0);
  }
}

const tracked = ['next-env.d.ts', 'tsconfig.json'].map((name) => ({
  path: `${webDir}/${name}`,
  content: readFileSync(`${webDir}/${name}`),
}));
const restore = () => {
  for (const file of tracked) {
    if (!existsSync(file.path) || !readFileSync(file.path).equals(file.content)) {
      writeFileSync(file.path, file.content);
    }
  }
};
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    restore();
    process.exit(130);
  });
}

console.log(`▸ Building apps/web into ${LAB_WEB_DIST_DIR} for ${LAB_ORIGIN}`);
const started = Date.now();
let status;
try {
  // memory-scope.sh needs the caller's session to open a scope; the build
  // itself gets only `buildEnv`, through `env -i`. pnpm's shim for next
  // rather than `pnpm exec`: pnpm checks its install against the environment
  // it finds, and in an emptied one on a CI runner it wants to reinstall. The
  // shim is what `pnpm exec` would run anyway, and it is what puts pnpm's
  // hoisted store on NODE_PATH, where the PostCSS step resolves
  // `@import 'tailwindcss'` (see e2e/firefox-harness/build-web.sh).
  const result = spawnSync(
    'bash',
    [
      `${root}scripts/memory-scope.sh`,
      'build',
      'security lab: web build',
      '--',
      'env',
      '-i',
      ...Object.entries(buildEnv).map(([name, value]) => `${name}=${value}`),
      'node_modules/.bin/next',
      'build',
    ],
    { cwd: webDir, stdio: 'inherit' },
  );
  status = result.status ?? 1;
} finally {
  restore();
}
if (status !== 0) {
  console.error(`✗ The lab's web build failed (status ${status}).`);
  process.exit(status);
}
writeFileSync(markerPath, `${key}\n`);
console.log(
  `✓ apps/web/${LAB_WEB_DIST_DIR} built in ${Math.round((Date.now() - started) / 1000)} s.`,
);
