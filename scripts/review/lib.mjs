/**
 * Small helpers of the review gate (`scripts/review.mjs`, issue #422).
 */

import { spawnSync } from 'node:child_process';
import { accessSync, constants, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

/** A reason the gate cannot give a verdict; exit status 2, with a hint. */
export class Undecided extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}

/**
 * Everything the gate asks git runs with configuration that cannot start a
 * program: no hooks (once the repository names its own hooks directory, a
 * hook would be code from the commit under review, running before its
 * review), no file system monitor, and no system or global configuration.
 * The diffs it reads say `--no-ext-diff --no-textconv` themselves.
 */
const GIT_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

export function gitEnvironment() {
  return { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
}

/** The arguments and options of a git call, for a caller that needs raw bytes. */
export function gitCall(args) {
  return { args: [...GIT_CONFIG, ...args], env: gitEnvironment() };
}

/** git in the current directory. Never throws. */
export function git(args, options = {}) {
  const call = gitCall(args);
  const result = spawnSync('git', call.args, {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    env: call.env,
    ...options,
  });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? '').trim(),
    raw: result.stdout ?? '',
    err: (result.stderr ?? '').trim(),
  };
}

/** The full commit name `ref` resolves to, or null. */
export function commitOf(ref) {
  const result = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return result.ok && result.out ? result.out : null;
}

export function treeOf(commit) {
  return git(['rev-parse', `${commit}^{tree}`]).out;
}

export function isAncestor(older, newer) {
  return git(['merge-base', '--is-ancestor', older, newer]).ok;
}

/** Written whole or not at all, readable by the owner only. */
export function writePrivate(path, text) {
  const partial = `${path}.partial-${String(process.pid)}`;
  writeFileSync(partial, text, { mode: 0o600 });
  renameSync(partial, path);
}

/**
 * A program by name: the first executable in PATH, then `~/.local/bin`, where
 * the installers of both `claude` and `hermes` put them. Null when neither has
 * it. There is deliberately no variable naming a binary: a knob that swaps the
 * reviewer is a quiet way around it (the tests put a stand-in first in PATH).
 */
export function findProgram(name) {
  const directories = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    join(process.env.HOME || homedir(), '.local', 'bin'),
  ];
  for (const directory of directories) {
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; the next directory.
    }
  }
  return null;
}

/**
 * Deletes a temporary directory the gate made itself with `mkdtemp`, and
 * nothing else: the path has to be a direct child of the system's temporary
 * directory whose name starts with `prefix`. Anything else is left alone and
 * said, never guessed at.
 */
export function removeOwnTemporary(path, prefix) {
  const resolved = resolve(path);
  const name = basename(resolved);
  if (dirname(resolved) !== resolve(tmpdir()) || !name.startsWith(prefix) || name === prefix) {
    console.warn(`Left ${resolved} alone: not a temporary directory of the review gate.`);
    return;
  }
  rmSync(resolved, { recursive: true, force: true });
}
