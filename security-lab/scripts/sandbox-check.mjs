#!/usr/bin/env node
/**
 * #180 against the real broker: the LaTeX container runs unprivileged,
 * read-only and without a network, and TeX inside it cannot get out (stage 3b
 * of issue #181, ADR-081, ADR-133 point 17).
 *
 *   node security-lab/scripts/sandbox-check.mjs --out <dir> --mode pr|local|release
 *        --fallback-image <ref> [--tex-images "a b"]
 *
 * Run by `lab.sh sandbox`, on the host and while the lab is down. Why not
 * inside the lab: the broker exists to be the one process with the Docker
 * socket, and the lab exists to hold no way to the host's daemon. A Docker
 * daemon of the lab's own would need a privileged container (which the lab's
 * own compose checks refuse, EXO-COMPOSE-001) and the 1.7 GB TeX image loaded
 * into it once more, beside a 3 GB budget. So this starts the broker as it is
 * built -- `packages/sandbox/dist/main.js`, the file `deploy.sh` installs --
 * as a child process on a socket of its own under `.lab/`, never the
 * deployment's broker or its socket, and talks to it through a client of the
 * lab's own (`src/sandbox-wire.mjs`). Docker itself is only asked whether an
 * image exists and, afterwards, whether a container this broker started is
 * gone. Nothing else on the host is looked at or touched.
 *
 * What it asks:
 *   - requests the policy has to refuse before anything starts;
 *   - an image that is not on the machine, which must not be pulled;
 *   - the container probe in both profiles (`src/sandbox-probe.mjs`);
 *   - the TeX probe in every TeX image on the machine. With `--mode release`
 *     a missing one is red; otherwise it is a skip with the reason, which is
 *     what the CI runner reports (it holds no TeX image, and pulling 1.7 GB
 *     per push buys the PR suite little the release suite does not have).
 *
 * Writes `sandbox.json` and `sandbox.junit.xml` into `--out`; exits non-zero
 * when a check failed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { toJunit } from '../src/host-checks.mjs';
import {
  CONTAINER_PROBE,
  containerProblems,
  parseProbe,
  refusedRequests,
  TEX_PROBE,
  texProblems,
} from '../src/sandbox-probe.mjs';
import { ask } from '../src/sandbox-wire.mjs';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index].replace(/^--/, ''), process.argv[index + 1]);
}
const out = args.get('out');
const mode = args.get('mode') ?? 'local';
const fallbackImage = args.get('fallback-image');
if (
  out === undefined ||
  fallbackImage === undefined ||
  !['pr', 'local', 'release'].includes(mode)
) {
  console.error(
    'Usage: sandbox-check.mjs --out <dir> --mode pr|local|release --fallback-image <ref> [--tex-images "a b"]',
  );
  process.exit(2);
}
const texImages = (args.get('tex-images') ?? 'exocortex-render:latest pandoc/extra:latest')
  .split(/\s+/)
  .filter((ref) => ref.length > 0);

const labDir = resolve(new URL('..', import.meta.url).pathname);
const repositoryRoot = resolve(labDir, '..');
const brokerMain = `${repositoryRoot}/packages/sandbox/dist/main.js`;
const stateDir = `${labDir}/.lab/sandbox`;
const socketPath = `${stateDir}/broker.sock`;
const ASK_TIMEOUT_MS = 180_000;

/** @type {{ name: string, status: 'passed' | 'failed' | 'skipped', message: string }[]} */
const results = [];
const record = (name, problems, passMessage, skipMessage = null) => {
  if (skipMessage !== null) results.push({ name, status: 'skipped', message: skipMessage });
  else if (problems.length > 0)
    results.push({ name, status: 'failed', message: problems.join('; ') });
  else results.push({ name, status: 'passed', message: passMessage });
};

const imagePresent = (ref) =>
  spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', ref], { stdio: 'ignore' })
    .status === 0;
/** Whether a container still exists, asked by the id its own probe printed. */
const containerGone = (id) =>
  spawnSync('docker', ['container', 'inspect', id], { stdio: 'ignore' }).status !== 0;

async function waitForSocket(broker) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(socketPath)) return;
    if (broker.exitCode !== null) throw new Error(`the broker exited with ${broker.exitCode}`);
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('the broker did not open its socket within 15 s');
}

/**
 * One probe through the broker. Returns its facts and what went wrong around
 * it: no exit frame, a refusal, a container that outlived its run.
 */
async function probe(profile, image, script) {
  const answer = await ask(socketPath, JSON.stringify({ profile, image, script }), ASK_TIMEOUT_MS);
  const facts = parseProbe(answer.stdout);
  const problems = [];
  if (answer.exit === null) problems.push('the broker sent no exit');
  else if (answer.exit.refused !== undefined) problems.push(`refused: ${answer.exit.refused}`);
  const hostname = facts.get('hostname') ?? '';
  if (hostname.length === 0)
    problems.push('the probe printed nothing (stderr: ' + answer.stderr.slice(0, 200) + ')');
  else if (!containerGone(hostname)) problems.push('the container is still there after its run');
  return { facts, problems, exit: answer.exit };
}

async function main() {
  if (!existsSync(brokerMain)) {
    record(
      'the broker is built',
      [`${brokerMain.replace(repositoryRoot, '<repository>')} is missing: run the build first`],
      '',
    );
    return;
  }
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  const broker = spawn(process.execPath, [brokerMain], {
    cwd: stateDir,
    // Nothing of this shell's environment but what finds `docker` and its
    // daemon: the broker needs no other value, and is given none.
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      ...(process.env.DOCKER_HOST === undefined ? {} : { DOCKER_HOST: process.env.DOCKER_HOST }),
      HOME: stateDir,
      EXOCORTEX_SANDBOX_SOCKET: socketPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /** @type {Record<string, unknown>[]} */
  const brokerLog = [];
  broker.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      try {
        brokerLog.push(JSON.parse(line));
      } catch {
        // Not one of its JSON lines; nothing it says matters beyond those.
      }
    }
  });
  broker.stderr.resume();
  // An interrupted check takes its broker with it, and the broker its
  // containers (its own shutdown kills what it started).
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.once(signal, () => {
      broker.kill('SIGTERM');
      process.exit(130);
    });
  }

  try {
    await waitForSocket(broker);
    const presentTex = texImages.filter(imagePresent);
    const baseImage = presentTex[0] ?? fallbackImage;

    // 1. What the policy refuses before anything starts.
    {
      const problems = [];
      for (const request of refusedRequests(baseImage)) {
        const answer = await ask(socketPath, request.line, ASK_TIMEOUT_MS);
        if (answer.exit?.refused !== request.reason) {
          problems.push(`${request.name}: answered ${JSON.stringify(answer.exit)}`);
        }
        if (answer.stdout.includes('refused-request-ran')) problems.push(`${request.name}: it ran`);
      }
      record(
        '#180 the broker refuses a request outside its policy before starting anything',
        problems,
        `${refusedRequests(baseImage).length} requests refused, each for its own reason, none ran`,
      );
    }

    // 2. An image that is not here is not fetched.
    {
      const missing = 'exocortex-lab-no-such-image:never';
      const answer = await ask(
        socketPath,
        JSON.stringify({ profile: 'render', image: missing, script: 'echo ran' }),
        ASK_TIMEOUT_MS,
      );
      const problems = [];
      if (answer.exit === null || answer.exit.exitCode === 0)
        problems.push(`answered ${JSON.stringify(answer.exit)}`);
      if (!/no such image/i.test(answer.stderr))
        problems.push('stderr does not say the image is missing');
      if (imagePresent(missing)) problems.push('the image is on the machine now: it was pulled');
      record(
        '#180 the broker never pulls an image',
        problems,
        'an unknown image ends as "no such image", and nothing was pulled',
      );
    }

    // 3. The container itself, in both profiles.
    for (const profile of /** @type {const} */ (['render', 'project'])) {
      const run = await probe(profile, baseImage, CONTAINER_PROBE);
      record(
        `#180 a ${profile} container runs as nobody, without capabilities, read-only and without a network`,
        [...run.problems, ...containerProblems(run.facts, profile)],
        `${baseImage}: uid ${run.facts.get('uid')}, every capability set empty, no new privileges, seccomp on, root read-only, /tmp the one tmpfs, only loopback, nothing mounted, memory ${run.facts.get('memory_max')}, pids ${run.facts.get('pids_max')}; removed after its run`,
      );
    }

    // 4. TeX inside it, in every TeX image there is.
    for (const image of texImages) {
      const name = `#180 TeX in ${image} runs no shell command and writes nothing outside its directory`;
      if (!presentTex.includes(image)) {
        if (mode === 'release') record(name, [`${image} is not on this machine`], '');
        else
          record(
            name,
            [],
            '',
            `${image} is not on this machine (the CI runner holds no TeX image); the release suite requires it`,
          );
        continue;
      }
      const run = await probe('project', image, TEX_PROBE);
      record(
        name,
        [...run.problems, ...texProblems(run.facts)],
        `the document compiled; \\write18 logged and refused (shell_escape=${run.facts.get('shell_escape')}), writing by an absolute path and above the directory refused (openout_any=${run.facts.get('openout_any')}), no host file and no Docker socket to find`,
      );
    }
  } finally {
    broker.kill('SIGTERM');
    await new Promise((done) => {
      if (broker.exitCode !== null) done(undefined);
      else broker.once('exit', () => done(undefined));
      setTimeout(() => done(undefined), 5_000).unref();
    });
    rmSync(stateDir, { recursive: true, force: true });
  }

  const runs = brokerLog.filter((entry) => entry.event === 'sandbox.run').length;
  const refusals = brokerLog.filter((entry) => entry.event === 'sandbox.refused').length;
  return { runs, refusals };
}

const counts = await main().catch((error) => {
  record('the sandbox check ran to its end', [String(error?.message ?? error)], '');
  return null;
});

mkdirSync(out, { recursive: true });
const verdict = results.some((result) => result.status === 'failed') ? 'red' : 'green';
writeFileSync(
  `${out}/sandbox.json`,
  `${JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      mode,
      verdict,
      broker: 'packages/sandbox/dist/main.js',
      brokerLog: counts,
      results,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(`${out}/sandbox.junit.xml`, toJunit('security-lab sandbox (#180)', results));
for (const result of results) {
  const mark = { passed: '✓', failed: '✗', skipped: '–' }[result.status];
  console.log(`${mark} ${result.name}\n    ${result.message}`);
}
process.exit(verdict === 'red' ? 1 : 0);
