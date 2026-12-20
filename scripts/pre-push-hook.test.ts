import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * The push hook of this host (issue #422, S2), `deploy/git-hooks/pre-push`:
 * first live, then pushed. Real pushes from a throwaway repository into a
 * throwaway bare remote, with core.hooksPath of the throwaway repository
 * naming the hook's source directory, and a marker written the way deploy.sh
 * writes it. Nothing here reaches a network, the deployment's clone or its
 * marker. And the part of deploy.sh that reads core.hooksPath, cut out of the
 * script between its markers and run against a throwaway repository.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const hookDir = join(repoRoot, 'deploy', 'git-hooks');
const hook = join(hookDir, 'pre-push');
const deploy = readFileSync(join(repoRoot, 'scripts', 'deploy.sh'), 'utf8');
const installed = '/usr/local/lib/exocortex-git-hooks';

let root: string;
let repo: string;
let remote: string;

/** A git with nothing of this machine's own configuration. */
function environment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.org',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.org',
    LC_ALL: 'C.UTF-8',
  };
}

function gitIn(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, env: environment(), encoding: 'utf8' }).trim();
}

function commit(dir: string, text: string): string {
  writeFileSync(join(dir, 'a.txt'), text);
  gitIn(dir, 'add', 'a.txt');
  gitIn(dir, 'commit', '-q', '-m', `change to ${text.trim()}`);
  return gitIn(dir, 'rev-parse', 'HEAD');
}

function markLive(value: string): void {
  writeFileSync(join(repo, '.last-deployed-sha'), value);
}

interface Push {
  status: number | null;
  output: string;
}

function push(...args: string[]): Push {
  const result = spawnSync('git', ['push', '--porcelain', 'origin', ...args], {
    cwd: repo,
    env: environment(),
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** What the remote's ref points at, or null. */
function onRemote(ref: string): string | null {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], {
    cwd: remote,
    env: environment(),
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'exocortex-pre-push-test-'));
  repo = join(root, 'repo');
  remote = join(root, 'remote.git');
  mkdirSync(repo);
  gitIn(root, 'init', '-q', '--bare', '-b', 'master', remote);
  gitIn(repo, 'init', '-q', '-b', 'master');
  writeFileSync(join(repo, '.gitignore'), '.last-deployed-sha\n');
  gitIn(repo, 'add', '.gitignore');
  gitIn(repo, 'remote', 'add', 'origin', remote);
  gitIn(repo, 'config', 'core.hooksPath', hookDir);
});

afterEach(() => {
  // Only the directory this file made with mkdtemp, checked before it goes.
  if (dirname(root) === tmpdir() && basename(root).startsWith('exocortex-pre-push-test-')) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('the push hook', () => {
  it('is an executable shell script', () => {
    expect(statSync(hook).mode & 0o111).toBe(0o111);
    expect(readFileSync(hook, 'utf8').startsWith('#!/bin/sh\n')).toBe(true);
  });

  it('lets the live commit onto master', () => {
    const live = commit(repo, 'one\n');
    markLive(live);
    const result = push('master');
    expect(result.status, result.output).toBe(0);
    expect(onRemote('refs/heads/master')).toBe(live);
  });

  it('takes the marker as deploy.sh writes it, and with a line break', () => {
    const live = commit(repo, 'one\n');
    markLive(`${live}\n`);
    expect(push('master').status).toBe(0);
  });

  it('lets an ancestor of the live commit onto master', () => {
    const first = commit(repo, 'one\n');
    const live = commit(repo, 'two\n');
    markLive(live);
    const result = push(`${first}:refs/heads/master`);
    expect(result.status, result.output).toBe(0);
    expect(onRemote('refs/heads/master')).toBe(first);
  });

  it('refuses a commit that is not live yet, and pushes nothing', () => {
    const live = commit(repo, 'one\n');
    markLive(live);
    expect(push('master').status).toBe(0);
    const next = commit(repo, 'two\n');
    const result = push('master');
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('nicht live');
    expect(result.output).toContain(next.slice(0, 8));
    expect(result.output).toContain('bash scripts/deploy.sh');
    expect(onRemote('refs/heads/master')).toBe(live);
  });

  it('refuses a commit beside the live one', () => {
    const base = commit(repo, 'one\n');
    const live = commit(repo, 'two\n');
    markLive(live);
    gitIn(repo, 'checkout', '-q', '-b', 'side', base);
    commit(repo, 'three\n');
    const result = push('side:refs/heads/master');
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('nicht live');
    expect(onRemote('refs/heads/master')).toBeNull();
  });

  it('refuses a whole push when one of its refs is master and not live', () => {
    markLive(commit(repo, 'one\n'));
    commit(repo, 'two\n');
    gitIn(repo, 'branch', 'feature');
    const result = push('feature', 'master');
    expect(result.status).not.toBe(0);
    expect(onRemote('refs/heads/feature')).toBeNull();
  });

  it('refuses deleting master', () => {
    const live = commit(repo, 'one\n');
    markLive(live);
    expect(push('master').status).toBe(0);
    for (const args of [[':master'], ['--delete', 'master']]) {
      const result = push(...args);
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('master zu löschen');
      expect(onRemote('refs/heads/master')).toBe(live);
    }
  });

  it('lets every other branch and every tag through, live or not', () => {
    markLive(commit(repo, 'one\n'));
    const next = commit(repo, 'two\n');
    gitIn(repo, 'branch', 'feature');
    gitIn(repo, 'tag', 'v-next');
    expect(push('feature').status).toBe(0);
    expect(push('v-next').status).toBe(0);
    expect(onRemote('refs/heads/feature')).toBe(next);
    expect(onRemote('refs/heads/master')).toBeNull();
    expect(push(':feature').status).toBe(0);
    expect(onRemote('refs/heads/feature')).toBeNull();
  });

  it('refuses master when nothing is live, and says why', () => {
    commit(repo, 'one\n');
    const result = push('master');
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('.last-deployed-sha fehlt');
    expect(result.output).toContain('bash scripts/deploy.sh');
    expect(onRemote('refs/heads/master')).toBeNull();
  });

  it('refuses master when the marker names no commit of this repository', () => {
    const head = commit(repo, 'one\n');
    for (const [marker, says] of [
      ['', 'keinen vollständigen'],
      [head.slice(0, 12), 'keinen vollständigen'],
      [`${head}x`, 'keinen vollständigen'],
      ['0123456789abcdef0123456789abcdef01234567', 'kein Commit'],
    ] as const) {
      markLive(marker);
      const result = push('master');
      expect(result.status, marker).not.toBe(0);
      expect(result.output, marker).toContain(says);
    }
    expect(onRemote('refs/heads/master')).toBeNull();
  });

  it('reads the main working tree’s marker from a linked worktree', () => {
    const live = commit(repo, 'one\n');
    markLive(live);
    const tree = join(root, 'tree');
    gitIn(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
    expect(
      spawnSync('git', ['push', 'origin', 'side:refs/heads/master'], {
        cwd: tree,
        env: environment(),
      }).status,
    ).toBe(0);
    const next = commit(tree, 'two\n');
    const refused = spawnSync('git', ['push', 'origin', 'side:refs/heads/master'], {
      cwd: tree,
      env: environment(),
      encoding: 'utf8',
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(next.slice(0, 8));
    expect(onRemote('refs/heads/master')).toBe(live);
  });
});

describe('deploy.sh and the push hook', () => {
  const at = (text: string): number => deploy.indexOf(text);

  /** deploy.sh's reading of core.hooksPath, run in the throwaway repository. */
  function setting(): { code: number | null; output: string } {
    const part = deploy.slice(at('# >>> push hook setting'), at('# <<< push hook setting'));
    expect(part.length).toBeGreaterThan(0);
    const script = [
      'set -euo pipefail',
      'fail() { printf "FAIL %s\\n" "$1"; exit 1; }',
      `PUSH_HOOKS_DIR=${installed}`,
      part,
      'push_hook_setting',
      'refuse_other_push_hook_setting "test"',
      'printf "%s\\n" "$PUSH_HOOK_SETTING"',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], {
      cwd: repo,
      env: environment(),
      encoding: 'utf8',
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}`.trim() };
  }

  it('tells an unset setting, its own and any other apart, and stops on the last', () => {
    gitIn(repo, 'config', '--unset', 'core.hooksPath');
    expect(setting()).toEqual({ code: 0, output: 'unset' });
    gitIn(repo, 'config', 'core.hooksPath', installed);
    expect(setting()).toEqual({ code: 0, output: 'ours' });
    gitIn(repo, 'config', 'core.hooksPath', '/dev/null');
    const other = setting();
    expect(other.code).toBe(1);
    expect(other.output).toContain('FAIL core.hooksPath is not what this deploy sets');
  });

  it('counts a second value in another scope as a change', () => {
    gitIn(repo, 'config', 'core.hooksPath', installed);
    writeFileSync(join(root, '.gitconfig'), '[core]\n\thooksPath = /tmp/elsewhere\n');
    expect(setting().code).toBe(1);
  });

  it('installs the hook from the repository as root, outside it, after checking HEAD', () => {
    expect(deploy).toContain(`PUSH_HOOKS_DIR=${installed}`);
    expect(deploy).toContain('PUSH_HOOK_SOURCE=deploy/git-hooks/pre-push');
    expect(deploy).toContain('git config --local core.hooksPath "$PUSH_HOOKS_DIR"');
    const step = deploy.slice(at('step "Step 5g — push hook"'));
    expect(step.indexOf('refuse_if_moved')).toBeGreaterThan(0);
    expect(step.indexOf('refuse_if_moved')).toBeLessThan(step.indexOf('sudo install'));
    expect(step.indexOf('try_push_hook "$PUSH_HOOK.next"')).toBeLessThan(
      step.indexOf('sudo mv -T "$PUSH_HOOK.next" "$PUSH_HOOK"'),
    );
    // Before the build: a changed setting stops the deploy while nothing is touched.
    expect(at('refuse_other_push_hook_setting "nothing was built')).toBeLessThan(
      at('bash scripts/build.sh'),
    );
    // And the step comes before the restart and the marker.
    expect(at('step "Step 5g — push hook"')).toBeLessThan(at('step "Step 6 — restart'));
  });

  it('asks the hook the deploy would install the way the step does', () => {
    const zero = '0'.repeat(40);
    const head = commit(repo, 'one\n');
    const ask = (line: string) =>
      spawnSync(hook, ['origin', remote], { cwd: repo, env: environment(), input: line }).status;
    expect(ask(`(delete) ${zero} refs/heads/master ${head}\n`)).not.toBe(0);
    expect(ask(`refs/heads/deploy-hook-probe ${head} refs/heads/deploy-hook-probe ${zero}\n`)).toBe(
      0,
    );
  });
});
