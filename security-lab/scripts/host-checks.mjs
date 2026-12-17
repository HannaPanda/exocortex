#!/usr/bin/env node
/**
 * The half of the isolation proof only the host can give (issue #181).
 *
 *   node security-lab/scripts/host-checks.mjs --env-lab <file> --production-env <file>
 *        --project exocortex-lab --budget 3G --out <dir>
 *
 * The suite asks from inside the lab whether anything outside answers. This
 * asks from outside whether anything of the deployment went in: a value of
 * the production `.env`, a volume, the repository root, the Docker socket, a
 * network with a route out, a published port, a container without a limit.
 *
 * The production `.env` is read to compare and for nothing else: every value
 * is reduced to a SHA-256 digest in memory, and only counts ever leave this
 * process. Not one value, digest or key of it is printed or written.
 *
 * Writes `host-checks.json` and `host-checks.junit.xml` into the report
 * directory and exits non-zero when a check failed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parseSize } from '../src/compose-budget.mjs';
import {
  APPLICATION_CONTAINERS,
  digestsOf,
  NON_SECRET_KEYS,
  parseEnvFile,
  toJunit,
} from '../src/host-checks.mjs';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index].replace(/^--/, ''), process.argv[index + 1]);
}
for (const required of ['env-lab', 'production-env', 'project', 'budget', 'out']) {
  if (!args.has(required)) {
    console.error(`Missing --${required}`);
    process.exit(2);
  }
}
const project = args.get('project');
const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);

/** @type {{ name: string, status: 'passed' | 'failed' | 'skipped', message: string }[]} */
const results = [];
const record = (name, failures, passMessage, skipMessage = null) => {
  if (skipMessage !== null) results.push({ name, status: 'skipped', message: skipMessage });
  else if (failures.length > 0)
    results.push({ name, status: 'failed', message: failures.join('; ') });
  else results.push({ name, status: 'passed', message: passMessage });
};

const docker = (...command) => execFileSync('docker', command, { encoding: 'utf8' }).trim();
const inspect = (kind, ids) =>
  ids.length === 0 ? [] : JSON.parse(docker(kind, 'inspect', ...ids));

const containerIds = docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`)
  .split('\n')
  .filter((id) => id.length > 0);
const containers = inspect('container', containerIds);
const nameOf = (container) => container.Name.replace(/^\//, '');

// --- 1. Configuration ---------------------------------------------------------
const lab = parseEnvFile(readFileSync(args.get('env-lab'), 'utf8'));
const productionPath = args.get('production-env');
const production = existsSync(productionPath)
  ? digestsOf(parseEnvFile(readFileSync(productionPath, 'utf8')))
  : null;

{
  const compared = [...lab].filter(([key]) => !NON_SECRET_KEYS.has(key));
  const shared =
    production === null
      ? []
      : [...digestsOf(new Map(compared))].filter((digest) => production.has(digest));
  record(
    'configuration: .env.lab shares no value with the production .env',
    shared.length > 0
      ? [`${shared.length} value(s) of .env.lab also occur in the production .env`]
      : [],
    `${compared.length} values compared by digest; left out as public constants: ${
      [...lab.keys()].filter((key) => NON_SECRET_KEYS.has(key)).join(', ') || 'none'
    }`,
    production === null
      ? 'no production .env on this machine (a CI runner): nothing to compare against'
      : null,
  );
}

{
  const failures = [];
  let compared = 0;
  if (production !== null) {
    const imageEnv = new Map();
    for (const container of containers) {
      if (!imageEnv.has(container.Image)) {
        const [image] = inspect('image', [container.Image]);
        imageEnv.set(container.Image, new Set(image?.Config?.Env ?? []));
      }
      const fromImage = imageEnv.get(container.Image);
      const given = new Map();
      for (const entry of container.Config.Env ?? []) {
        if (fromImage.has(entry)) continue;
        const separator = entry.indexOf('=');
        const key = entry.slice(0, separator);
        if (!NON_SECRET_KEYS.has(key)) given.set(key, entry.slice(separator + 1));
      }
      compared += given.size;
      const shared = [...digestsOf(given)].filter((digest) => production.has(digest));
      if (shared.length > 0)
        failures.push(`${nameOf(container)} holds ${shared.length} production value(s)`);
    }
  }
  record(
    'configuration: no lab container was given a value of the production .env',
    failures,
    `${compared} variables across ${containers.length} containers compared by digest`,
    production === null
      ? 'no production .env on this machine (a CI runner): nothing to compare against'
      : null,
  );
}

// --- 2. Networks --------------------------------------------------------------
{
  const [network] = inspect('network', [`${project}_lab`]);
  const failures = [];
  if (network?.Internal !== true) failures.push(`${project}_lab is not internal`);
  // An internal bridge still holds an address on the host unless told not
  // to, and that address reaches every service the host listens on.
  if (network?.Options?.['com.docker.network.bridge.inhibit_ipv4'] !== 'true') {
    failures.push(`${project}_lab gives the host an address on the lab network`);
  }
  if ((network?.IPAM?.Config ?? []).some((config) => (config.Gateway ?? '') !== '')) {
    failures.push(`${project}_lab has a gateway`);
  }
  record(
    'network: the lab network is internal and the host has no address on it',
    failures,
    `${project}_lab: internal, no gateway, no host address`,
  );
}

{
  const failures = [];
  for (const container of containers) {
    const name = nameOf(container);
    const mode = container.HostConfig.NetworkMode;
    const networks = Object.keys(container.NetworkSettings.Networks ?? {});
    const allowed =
      name === `${project}-door` ? [`${project}_lab`, `${project}_door`] : [`${project}_lab`];
    if (mode.startsWith('container:')) {
      const owner = containers.find((candidate) => mode === `container:${candidate.Id}`);
      if (owner === undefined || nameOf(owner) !== `${project}-gateway`) {
        failures.push(
          `${name} shares the network namespace of something other than the lab gateway`,
        );
      }
      continue;
    }
    const foreign = networks.filter((network) => !allowed.includes(network));
    if (foreign.length > 0) failures.push(`${name} is attached to ${foreign.join(', ')}`);
    const ports = Object.entries(container.HostConfig.PortBindings ?? {});
    for (const [, bindings] of ports) {
      for (const binding of bindings ?? []) {
        if (name !== `${project}-door` || binding.HostIp !== '127.0.0.1') {
          failures.push(`${name} publishes a port on ${binding.HostIp || 'every address'}`);
        }
      }
    }
  }
  record(
    'network: every container is on the lab network only and publishes nothing',
    failures,
    `${containers.length} containers checked`,
  );
}

{
  const [network] = inspect('network', [`${project}_lab`]);
  const strangers = Object.values(network?.Containers ?? {})
    .map((entry) => entry.Name)
    .filter((name) => !name.startsWith(`${project}-`));
  record(
    'network: no container of another project is attached to the lab network',
    strangers.length > 0 ? [`${strangers.length} foreign container(s) on ${project}_lab`] : [],
    'only the lab’s own containers',
  );
}

// --- 3. Mounts ----------------------------------------------------------------
{
  const failures = [];
  const forbidden = new Set([
    repositoryRoot,
    `${repositoryRoot}/.env`,
    `${repositoryRoot}/.env.local`,
  ]);
  for (const container of containers) {
    const name = nameOf(container);
    for (const mount of container.Mounts ?? []) {
      if (mount.Type === 'volume') failures.push(`${name} mounts a volume`);
      if (mount.Type === 'bind') {
        if (forbidden.has(mount.Source))
          failures.push(`${name} mounts ${mount.Source.replace(repositoryRoot, '<repository>')}`);
        if (mount.Source.endsWith('.sock')) failures.push(`${name} mounts a socket`);
        const writable =
          mount.RW === true &&
          !(name.startsWith(`${project}-runner`) && mount.Destination === '/out');
        if (writable) failures.push(`${name} mounts ${mount.Destination} writable`);
      }
    }
  }
  record(
    'mounts: no volume, no socket, no repository root or .env, nothing writable',
    failures,
    `${containers.reduce((sum, container) => sum + (container.Mounts ?? []).length, 0)} mounts checked`,
  );
}

{
  const failures = [];
  const running = containers.filter(
    (container) =>
      container.State.Running &&
      APPLICATION_CONTAINERS.includes(nameOf(container).replace(`${project}-`, '')),
  );
  for (const container of running) {
    try {
      docker(
        'exec',
        container.Id,
        'sh',
        '-c',
        'test ! -e /repo/.env && test ! -e /repo/.env.local',
      );
    } catch {
      failures.push(`${nameOf(container)} can see a .env at the repository root`);
    }
  }
  record(
    'mounts: the repository’s .env does not exist inside the application containers',
    failures,
    `${running.length} application containers looked into`,
    running.length === 0 ? 'no application container is running' : null,
  );
}

// --- 4. Memory ----------------------------------------------------------------
{
  const failures = [];
  let total = 0;
  for (const container of containers.filter((candidate) => candidate.State.Running)) {
    const limit = container.HostConfig.Memory;
    if (!limit) failures.push(`${nameOf(container)} has no memory limit`);
    else if (container.HostConfig.MemorySwap !== limit)
      failures.push(`${nameOf(container)} may swap`);
    total += limit / 1024 / 1024;
  }
  const budget =
    args.get('budget') === 'off' ? Number.POSITIVE_INFINITY : parseSize(args.get('budget'));
  if (total > budget)
    failures.push(`running containers may take ${total} MiB, budget ${args.get('budget')}`);
  record(
    'memory: every running container is limited, together within the budget',
    failures,
    `${Math.round(total)} MiB across the running containers, budget ${args.get('budget')}`,
  );
}

// --- Report -------------------------------------------------------------------
const out = args.get('out');
writeFileSync(`${out}/host-checks.json`, `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(`${out}/host-checks.junit.xml`, toJunit('security-lab host checks', results));

for (const result of results) {
  const mark = { passed: '✓', failed: '✗', skipped: '–' }[result.status];
  console.log(`${mark} ${result.name}\n    ${result.message}`);
}
process.exit(results.some((result) => result.status === 'failed') ? 1 : 0);
