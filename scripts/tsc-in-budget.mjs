#!/usr/bin/env node
/**
 * `tsc`, started only when the memory it needed last time still fits.
 *
 *   node ../../scripts/tsc-in-budget.mjs -p tsconfig.json --noEmit
 *
 * Every workspace's `typecheck` and `build` call tsc through this file. Outside
 * a memory limit -- a terminal, the CI runner -- it is plain tsc and nothing
 * else. Inside one (`scripts/memory-scope.sh` puts `pnpm typecheck` into a
 * cgroup with `memory.max`), each run first reserves its expected peak in a
 * ledger shared by everything in that cgroup and waits until the reservations
 * fit under the limit. Afterwards it records what it really needed, so the
 * next run plans with this machine's own numbers, and the plan follows the
 * projects as they grow without anybody keeping a list. The reasons and the
 * measurements are in `scripts/lib/typecheck-budget.mjs`.
 *
 * Turbo still decides the order and keeps its four slots; a task waiting here
 * holds one of them while lighter projects go ahead in the others.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  headroomWarning,
  mayStart,
  needMiB,
  parseMemoryMax,
  plannedPeak,
  recordPeak,
} from './lib/typecheck-budget.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
// Through `package.json`: TypeScript 7's `exports` map does not list `./bin/tsc`
// (the same lookup as scripts/check-typecheck-coverage.mjs).
const tsc = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
);
const args = process.argv.slice(2);
const GNU_TIME = '/usr/bin/time';
const POLL_MS = 250;
const STALE_LOCK_MS = 10_000;

function ownCgroup() {
  try {
    const line = readFileSync('/proc/self/cgroup', 'utf8')
      .split('\n')
      .find((entry) => entry.startsWith('0::'));
    if (!line) return null;
    const path = line.slice(3);
    const limitMiB = parseMemoryMax(
      readFileSync(join('/sys/fs/cgroup', path, 'memory.max'), 'utf8'),
    );
    return limitMiB === null ? null : { path, limitMiB };
  } catch {
    return null;
  }
}

function run(command, commandArgs) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { stdio: 'inherit' });
    const forward = (signal) => child.kill(signal);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    child.on('exit', (code, signal) => {
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve(code ?? (signal === 'SIGKILL' ? 137 : 1));
    });
  });
}

const cgroup = ownCgroup();
if (cgroup === null) process.exit(await run(process.execPath, [tsc, ...args]));

// --- inside a limit -----------------------------------------------------------

const key = `${relative(repoRoot, process.cwd()) || '.'} ${args.join(' ')}`;
const peaksFile = join(repoRoot, 'node_modules', '.cache', 'exocortex', 'typecheck-peaks.json');
const ledger = join(
  tmpdir(),
  `exocortex-typecheck-${createHash('sha1').update(cgroup.path).digest('hex').slice(0, 12)}`,
);
const lock = join(ledger, 'lock');

// A task killed outright (SIGKILL from turbo or the kernel) leaves its ledger
// behind once its scope is gone, and nothing else would ever enter it again.
const DAY_MS = 24 * 60 * 60 * 1000;
for (const entry of readdirSync(tmpdir())) {
  if (!entry.startsWith('exocortex-typecheck-')) continue;
  const old = join(tmpdir(), entry);
  try {
    if (old !== ledger && Date.now() - statSync(old).mtimeMs > DAY_MS) {
      rmSync(old, { recursive: true, force: true });
    }
  } catch {
    // Removed by another task first.
  }
}
const slot = join(ledger, `slot-${process.pid}`);
mkdirSync(ledger, { recursive: true });

function readPeaks() {
  try {
    return JSON.parse(readFileSync(peaksFile, 'utf8'));
  } catch {
    return {};
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** The reservations of tasks still running; a dead task's slot is removed. */
function heldReservations() {
  const held = [];
  for (const entry of readdirSync(ledger)) {
    if (!entry.startsWith('slot-')) continue;
    const pid = Number(entry.slice(5));
    const file = join(ledger, entry);
    if (!alive(pid)) {
      rmSync(file, { force: true });
      continue;
    }
    try {
      const mib = Number(readFileSync(file, 'utf8'));
      if (Number.isFinite(mib)) held.push(mib);
    } catch {
      // Released between the listing and the read: nothing held any more.
    }
  }
  return held;
}

function tryLock() {
  try {
    mkdirSync(lock);
    return true;
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS)
        rmSync(lock, { recursive: true, force: true });
    } catch {
      // Released between the two calls: the next round takes it.
    }
    return false;
  }
}

const need = needMiB(plannedPeak(readPeaks()[key]));
for (;;) {
  // Again on every round: the last task of a run removes the empty ledger.
  mkdirSync(ledger, { recursive: true });
  if (tryLock()) {
    try {
      if (mayStart({ held: heldReservations(), need, limitMiB: cgroup.limitMiB })) {
        writeFileSync(slot, String(need));
        break;
      }
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

const release = () => {
  rmSync(slot, { force: true });
  try {
    // Every scope gets a ledger of its own; the last one out removes it. Fails
    // harmlessly while another task's slot, peak file or the lock is inside.
    rmdirSync(ledger);
  } catch {
    // Still in use.
  }
};
process.on('exit', release);

let status;
if (existsSync(GNU_TIME)) {
  const measured = join(ledger, `peak-${process.pid}`);
  status = await run(GNU_TIME, ['-f', '%M', '-o', measured, process.execPath, tsc, ...args]);
  try {
    // GNU time writes "Command terminated by signal N" above the number when
    // the compiler was killed; the peak is the last line either way.
    const kib = Number(readFileSync(measured, 'utf8').trim().split('\n').pop());
    rmSync(measured, { force: true });
    if (kib > 0) {
      const peakMiB = Math.ceil(kib / 1024);
      const peaks = readPeaks();
      peaks[key] = recordPeak(peaks[key], peakMiB);
      mkdirSync(dirname(peaksFile), { recursive: true });
      const temporary = `${peaksFile}.${process.pid}`;
      writeFileSync(temporary, `${JSON.stringify(peaks, null, 2)}\n`);
      renameSync(temporary, peaksFile);
      const warning = headroomWarning({
        key,
        peakMiB: plannedPeak(peaks[key]),
        limitMiB: cgroup.limitMiB,
      });
      if (warning) process.stderr.write(`${warning}\n`);
    }
  } catch {
    // No measurement this time; the next run plans with the last one.
  }
} else {
  status = await run(process.execPath, [tsc, ...args]);
}
release();
process.exit(status);
