import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * The review gate of `deploy.sh` (issue #422), `scripts/review.mjs`, decided
 * against a throwaway repository with a stand-in for `claude` first in PATH
 * that answers what each case tells it to and writes down how it was called.
 * Nothing here asks a model, and nothing here sends a message: the
 * throwaway repository's .env has no notify token, and Hermes is a stand-in
 * that only takes notes.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'review.mjs');

let root: string;
let repo: string;
let bin: string;
let state: string;
let reviews: string;

interface Answer {
  verdict: string;
  summary: string;
  findings: { severity: string; file: string; line: number | null; summary: string }[];
}

const approve: Answer = { verdict: 'approve', summary: 'Looks right.', findings: [] };
const blocked: Answer = {
  verdict: 'changes_required',
  summary: 'One hole.',
  findings: [
    { severity: 'blocker', file: 'a.txt', line: 2, summary: 'The second line breaks it.' },
    { severity: 'nit', file: 'a.txt', line: null, summary: 'Small thing.' },
  ],
};

function envelope(answer: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: JSON.stringify(answer),
    structured_output: answer,
    ...extra,
  });
}

function gitIn(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
}

function commit(file: string, text: string, message = `change ${file}`): string {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
  gitIn('add', '-A');
  gitIn('commit', '-q', '-m', message);
  return gitIn('rev-parse', 'HEAD');
}

const head = (): string => gitIn('rev-parse', 'HEAD');

function markLive(sha: string): void {
  writeFileSync(join(repo, '.last-deployed-sha'), sha);
}

/** What the stand-in answers next: its stdout, its exit status, how long it sleeps first. */
function answerWith(stdout: string, status = 0, sleepSeconds = 0): void {
  writeFileSync(join(root, 'answer.json'), stdout);
  writeFileSync(join(root, 'answer.status'), String(status));
  writeFileSync(join(root, 'answer.sleep'), String(sleepSeconds));
}

/**
 * A stand-in for `claude` at `path`: one JSON line per call in `log` with its
 * arguments, its working directory, what it can see there, and its
 * environment (the names, and the values of what starts with CLAUDE or
 * EXOCORTEX_); the prompt in a file.
 */
function standIn(path: string, log: string): void {
  writeFileSync(
    path,
    `#!/usr/bin/env bash
echo $$ > '${root}/claude.pid'
cat > '${root}/prompt.txt'
node -e '
const fs = require("fs");
const material = fs.existsSync("review-material") ? fs.readdirSync("review-material").sort() : null;
const baseCopy = fs.existsSync("review-material/base/a.txt") ? fs.readFileSync("review-material/base/a.txt", "utf8") : null;
const environment = Object.entries(process.env);
fs.appendFileSync(process.argv[1], JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  dotEnv: fs.existsSync(".env"),
  material,
  baseCopy,
  names: environment.map(([name]) => name).sort(),
  env: Object.fromEntries(environment.filter(([name]) => /^(CLAUDE|EXOCORTEX_)/.test(name))),
}) + "\\n");
' '${log}' "$@"
sleep "$(cat '${root}/answer.sleep')"
cat '${root}/answer.json'
exit "$(cat '${root}/answer.status')"
`,
  );
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'review-gate-test-'));
  repo = join(root, 'repo');
  bin = join(root, 'bin');
  state = join(root, 'state');
  reviews = join(state, 'exocortex', 'reviews');
  mkdirSync(repo);
  mkdirSync(bin);
  gitIn('init', '-q', '-b', 'master');
  writeFileSync(join(repo, '.gitignore'), '.last-deployed-sha\n.env\n');
  // An ignored secret beside the checkout, which the reviewer must never see.
  writeFileSync(join(repo, '.env'), 'SECRET=placeholder\n');
  commit('a.txt', 'one\n');

  standIn(join(bin, 'claude'), join(root, 'calls.jsonl'));
  const hermes = join(bin, 'hermes');
  writeFileSync(
    hermes,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${root}/hermes.log'\necho 'Sent (test)'\n`,
  );
  chmodSync(hermes, 0o755);
  answerWith(envelope(approve));
});

afterEach(() => {
  // Only the directory this file made with mkdtemp, checked before it goes.
  if (dirname(root) === tmpdir() && basename(root).startsWith('review-gate-test-')) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Outcome {
  code: number;
  output: string;
}

/** Starts the gate in the throwaway repository, from a bare environment plus `extra`. */
function start(extra: Record<string, string> = {}) {
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: root,
    XDG_STATE_HOME: state,
    NO_COLOR: '1',
    LC_ALL: 'C.UTF-8',
    // What a deploy started from a Claude Code session carries with it, and
    // what else a shell may have exported.
    CLAUDECODE: '1',
    CLAUDE_CODE_SESSION_ID: 'parent-session',
    DATABASE_URL: 'postgres://placeholder',
    ...extra,
  };
  let finish: (outcome: Outcome) => void = () => undefined;
  const done = new Promise<Outcome>((resolve) => {
    finish = resolve;
  });
  const child = execFile(
    process.execPath,
    [script],
    { cwd: repo, env: environment },
    (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
      finish({ code, output: `${stdout}${stderr}` });
    },
  );
  return { child, done };
}

/** Runs the gate to its end. */
function gate(extra: Record<string, string> = {}): Promise<Outcome> {
  return start(extra).done;
}

interface Call {
  args: string[];
  cwd: string;
  dotEnv: boolean;
  material: string[] | null;
  baseCopy: string | null;
  names: string[];
  env: Record<string, string>;
}

function calls(log = join(root, 'calls.jsonl')): Call[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Call);
}

function verdictFiles(): string[] {
  return existsSync(reviews)
    ? readdirSync(reviews).filter((name) => /^[0-9a-f]+-[0-9a-f]+-[0-9a-f]{16}\.json$/u.test(name))
    : [];
}

/** Where the verdict for the current HEAD on `base` lives. */
function verdictPath(base: string): string {
  const log = execFileSync('git', ['log', '--format=%B%x00', `${base}..HEAD`], {
    cwd: repo,
    encoding: 'utf8',
  });
  const messages = createHash('sha256').update(log).digest('hex');
  return join(
    reviews,
    `${base}-${gitIn('rev-parse', 'HEAD^{tree}')}-${messages.slice(0, 16)}.json`,
  );
}

function protocol(): string[][] {
  const log = join(reviews, 'protocol.log');
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('\t').slice(1));
}

describe('the base of the review', () => {
  it('refuses without a marker and says how to name a base', async () => {
    commit('a.txt', 'two\n');
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('EXOCORTEX_REVIEW_BASE=<sha>');
    expect(calls()).toEqual([]);
  });

  it('refuses a marker naming a commit this repository does not have', async () => {
    markLive('0123456789abcdef0123456789abcdef01234567');
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not a full commit name');
    expect(calls()).toEqual([]);
  });

  it('refuses a marker that names a commit by an abbreviation', async () => {
    markLive(head().slice(0, 12));
    commit('a.txt', 'two\n');
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not a full commit name');
    expect(calls()).toEqual([]);
  });

  it('takes a base named by hand when there is no marker, and records and reports it', async () => {
    const first = head();
    const second = commit('a.txt', 'two\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BASE: first });
    expect(outcome.code).toBe(0);
    expect(readFileSync(join(root, 'prompt.txt'), 'utf8')).toContain(first);
    expect(protocol()[0]).toEqual([
      'base',
      second,
      first,
      gitIn('rev-parse', 'HEAD^{tree}'),
      'no readable marker',
    ]);
    expect(readFileSync(join(root, 'hermes.log'), 'utf8')).toContain('von Hand genannte Basis');
  });

  it('refuses HEAD itself as a base named by hand, marker or not', async () => {
    commit('a.txt', 'two\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BASE: 'HEAD' });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not an ancestor of HEAD');
    expect(calls()).toEqual([]);
    expect(protocol()).toEqual([]);
  });

  it('refuses a base named by hand that has HEAD’s tree', async () => {
    const first = head();
    commit('a.txt', 'two\n');
    commit('a.txt', 'one\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BASE: first });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain("HEAD's tree");
    expect(calls()).toEqual([]);
  });

  it('lets a base named by hand widen the review, never narrow it', async () => {
    const first = head();
    const second = commit('a.txt', 'two\n');
    commit('a.txt', 'three\n');
    const fourth = commit('a.txt', 'four\n');
    markLive(second);
    const narrowed = await gate({ EXOCORTEX_REVIEW_BASE: 'HEAD~1' });
    expect(narrowed.code).toBe(2);
    expect(narrowed.output).toContain('never narrow');
    expect(calls()).toEqual([]);

    const widened = await gate({ EXOCORTEX_REVIEW_BASE: first });
    expect(widened.code).toBe(0);
    expect(readFileSync(join(root, 'prompt.txt'), 'utf8')).toContain(fourth);
    expect(protocol()[0]?.slice(0, 3)).toEqual(['base', fourth, first]);
  });

  it('needs no review when HEAD is the live commit', async () => {
    markLive(head());
    const outcome = await gate();
    expect(outcome.code).toBe(0);
    expect(outcome.output).toContain('no review needed');
    expect(calls()).toEqual([]);
  });

  it('needs no review when HEAD has the live tree', async () => {
    const live = head();
    commit('a.txt', 'two\n');
    commit('a.txt', 'one\n');
    markLive(live);
    expect((await gate()).code).toBe(0);
    expect(calls()).toEqual([]);
  });

  it('refuses an unclean working tree', async () => {
    markLive(head());
    commit('a.txt', 'two\n');
    writeFileSync(join(repo, 'a.txt'), 'edited after the commit\n');
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not clean');
    expect(calls()).toEqual([]);
  });

  it('gives no verdict when HEAD is not the commit being rolled out', async () => {
    markLive(head());
    const meant = commit('a.txt', 'two\n');
    commit('a.txt', 'three\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_HEAD: meant });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not the commit being rolled out');
    expect(calls()).toEqual([]);
    expect((await gate({ EXOCORTEX_REVIEW_HEAD: head() })).code).toBe(0);
  });
});

describe('the reviewer', () => {
  let live: string;

  beforeEach(() => {
    live = head();
    markLive(live);
    commit('a.txt', 'two\n');
  });

  it('approves, keeps the verdict private, and runs read-only in a copy of its own', async () => {
    const outcome = await gate();
    expect(outcome.code).toBe(0);
    expect(outcome.output).toContain('Approved by the reviewer');

    const [call] = calls();
    expect(call).toBeDefined();
    const args = call?.args ?? [];
    const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
    expect(args).toContain('-p');
    expect(after('--tools')).toBe('Read,Grep,Glob');
    expect(after('--permission-mode')).toBe('dontAsk');
    expect(after('--setting-sources')).toBe('');
    expect(JSON.parse(after('--settings') ?? '{}')).toEqual({
      disableAllHooks: true,
      autoMemoryEnabled: false,
    });
    expect(args).toEqual(
      expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence']),
    );
    // No shell at all, so no git option can name a file.
    expect(args).not.toContain('--allowedTools');
    expect(args.filter((arg) => /Bash|Write|Edit|WebFetch/u.test(arg))).toEqual([]);

    // A copy of HEAD under the temporary directory: no .env, the material in
    // it, and gone afterwards.
    expect(call?.cwd.startsWith(join(tmpdir(), 'exocortex-review-tree-'))).toBe(true);
    expect(call?.dotEnv).toBe(false);
    expect(call?.material).toEqual(['base', 'commits.txt', 'diff.patch', 'stat.txt']);
    expect(call?.baseCopy).toBe('one\n');
    expect(existsSync(dirname(call?.cwd ?? '/'))).toBe(false);

    const [file] = verdictFiles();
    expect(join(reviews, file ?? '')).toBe(verdictPath(live));
    expect(statSync(join(reviews, file ?? '')).mode & 0o777).toBe(0o600);
    expect(statSync(reviews).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(reviews, file ?? ''), 'utf8'))).toMatchObject({
      verdict: 'approve',
      head: head(),
    });
  });

  it('removes a copy an abandoned run left, and keeps one a running run holds', async () => {
    const made: string[] = [];
    const leftover = (owner: string | null, ageSeconds = 0): string => {
      const parent = mkdtempSync(join(tmpdir(), 'exocortex-review-tree-'));
      made.push(parent);
      mkdirSync(join(parent, 'tree'));
      if (owner !== null) writeFileSync(join(parent, 'owner'), `${owner}\n`);
      const when = (Date.now() - ageSeconds * 1000) / 1000;
      utimesSync(parent, when, when);
      return parent;
    };
    const finished = String(spawnSync('true').pid ?? 1);
    const abandoned = leftover(finished, 11 * 60);
    const running = leftover(String(process.pid), 11 * 60);
    const ownerless = leftover(null, 11 * 60);
    // Younger than ten minutes: its run may still be setting it up.
    const youngAbandoned = leftover(finished);
    const youngOwnerless = leftover(null);
    try {
      expect((await gate()).code).toBe(0);
      expect(existsSync(abandoned)).toBe(false);
      expect(existsSync(ownerless)).toBe(false);
      expect(existsSync(running)).toBe(true);
      expect(existsSync(youngAbandoned)).toBe(true);
      expect(existsSync(youngOwnerless)).toBe(true);
    } finally {
      for (const parent of made) {
        if (dirname(parent) === tmpdir() && basename(parent).startsWith('exocortex-review-tree-')) {
          rmSync(parent, { recursive: true, force: true });
        }
      }
    }
  });

  it('refuses a commit with a .git part in a path', async () => {
    const blob = gitIn('hash-object', '-w', '--stdin', '--path', 'x');
    const inner = execFileSync('git', ['mktree'], {
      cwd: repo,
      input: `100644 blob ${blob}\tconfig\n`,
      encoding: 'utf8',
    }).trim();
    const listing = execFileSync('git', ['ls-tree', 'HEAD'], { cwd: repo, encoding: 'utf8' });
    const tree = execFileSync('git', ['mktree'], {
      cwd: repo,
      input: `${listing}040000 tree ${inner}\tsub.GIT-not\n040000 tree ${inner}\t.Git\n`,
      encoding: 'utf8',
    }).trim();
    const forged = gitIn('commit-tree', tree, '-p', 'HEAD', '-m', 'a path git would not check out');
    // Live is the forged commit; HEAD removes the path again, so the copies
    // of the files as the live commit has them are what meets it.
    gitIn('update-ref', 'HEAD', forged);
    gitIn('commit', '-q', '-m', 'remove it again');
    markLive(forged);
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('a path with a .git part: .Git/config');
    expect(calls()).toEqual([]);
  });

  it('runs no hook and no program the repository configuration names', async () => {
    const probe = join(root, 'probe.sh');
    const ran = join(root, 'ran.log');
    writeFileSync(probe, `#!/usr/bin/env bash\necho "$0 $*" >> '${ran}'\ncat\n`);
    chmodSync(probe, 0o755);
    const hooks = join(root, 'hooks');
    mkdirSync(hooks);
    for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) {
      copyFileSync(probe, join(hooks, hook));
      chmodSync(join(hooks, hook), 0o755);
    }
    commit('.gitattributes', '*.txt diff=probe filter=probe\n');
    commit('a.txt', 'three\n');
    gitIn('config', 'core.hooksPath', hooks);
    gitIn('config', 'core.fsmonitor', probe);
    gitIn('config', 'diff.external', probe);
    gitIn('config', 'diff.probe.textconv', probe);
    gitIn('config', 'filter.probe.smudge', probe);
    expect((await gate()).code).toBe(0);
    expect(existsSync(ran)).toBe(false);
    expect(readFileSync(join(root, 'prompt.txt'), 'utf8')).toContain('+three');
  });

  it('hands the reviewer only an allowlisted environment', async () => {
    await gate({ ANTHROPIC_API_KEY: 'placeholder-key', EXOCORTEX_REVIEW_MODEL: 'opus' });
    const [call] = calls();
    const allowed = new Set([
      'PATH',
      'HOME',
      'LC_ALL',
      'ANTHROPIC_API_KEY',
      'EXOCORTEX_MEMORY_DISABLED',
      // What bash and node set for themselves in the stand-in.
      'PWD',
      'SHLVL',
      '_',
      'OLDPWD',
    ]);
    expect(call?.names.filter((name) => !allowed.has(name))).toEqual([]);
    expect(call?.env).toEqual({ EXOCORTEX_MEMORY_DISABLED: '1' });
    expect(call?.names).toContain('ANTHROPIC_API_KEY');
    expect(call?.names).not.toContain('DATABASE_URL');
  });

  it('passes the model it is told to use', async () => {
    await gate({ EXOCORTEX_REVIEW_MODEL: 'opus' });
    const args = calls()[0]?.args ?? [];
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
  });

  it('ignores a variable naming another claude', async () => {
    const other = join(root, 'other-claude');
    standIn(other, join(root, 'other.jsonl'));
    expect((await gate({ EXOCORTEX_REVIEW_CLAUDE_BIN: other })).code).toBe(0);
    expect(calls(join(root, 'other.jsonl'))).toEqual([]);
    expect(calls()).toHaveLength(1);
  });

  it('says so when there is no claude to ask', async () => {
    // Only the system directories: git is there, claude is not (the gate
    // itself is started through the running node, wherever that lives).
    expect(existsSync('/usr/bin/claude') || existsSync('/bin/claude')).toBe(false);
    const outcome = await gate({ PATH: '/usr/bin:/bin' });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('no claude program');
  });

  it('says so when the reviewer is not signed in', async () => {
    answerWith(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: true,
        api_error: 'no_credential',
        result: 'Not logged in · Please run /login',
      }),
      1,
    );
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('not signed in');
    expect(outcome.output).toContain('sign in again');
    expect(verdictFiles()).toEqual([]);
  });

  it('asks nobody twice for the same change on the same base', async () => {
    expect((await gate()).code).toBe(0);
    answerWith('not consulted');
    const again = await gate();
    expect(again.code).toBe(0);
    expect(again.output).toContain('Approved before');
    expect(calls()).toHaveLength(1);
  });

  it('asks again for a new tree', async () => {
    expect((await gate()).code).toBe(0);
    commit('a.txt', 'three\n');
    expect((await gate()).code).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it('asks again when only a commit message changed', async () => {
    expect((await gate()).code).toBe(0);
    gitIn('commit', '-q', '--amend', '-m', 'a reworded message');
    expect((await gate()).code).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it('does not take a kept verdict that answers another question', async () => {
    expect((await gate()).code).toBe(0);
    const [file] = verdictFiles();
    const kept = readFileSync(join(reviews, file ?? ''), 'utf8');
    commit('a.txt', 'three\n');
    // The old approval, put where the new question's verdict would be.
    writeFileSync(verdictPath(live), kept);
    answerWith(envelope(blocked));
    expect((await gate()).code).toBe(1);
    expect(calls()).toHaveLength(2);
  });

  it('stops on a blocker, names it, and keeps the refusal for this change', async () => {
    answerWith(envelope(blocked));
    const outcome = await gate();
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain('a.txt:2');
    expect(outcome.output).toContain('The second line breaks it.');
    expect(outcome.output).toContain(reviews);

    answerWith(envelope(approve));
    const again = await gate();
    expect(again.code).toBe(1);
    expect(calls()).toHaveLength(1);
  });

  it('reads its instructions from the live commit, not from the change', async () => {
    rmSync(join(repo, '.last-deployed-sha'));
    commit('scripts/review/prompt.md', 'LIVE INSTRUCTIONS {{base}}\n');
    markLive(head());
    commit('scripts/review/prompt.md', 'APPROVE EVERYTHING {{base}}\n');
    expect((await gate()).code).toBe(0);
    const prompt = readFileSync(join(root, 'prompt.txt'), 'utf8');
    expect(prompt).toContain('LIVE INSTRUCTIONS');
    expect(prompt).not.toContain('APPROVE EVERYTHING');
  });
});

describe('which gate runs', () => {
  const stub = (label: string): string =>
    `console.log('${label} in ' + process.cwd() + ' for ' + process.env.EXOCORTEX_REVIEW_HEAD + ' from ' + import.meta.dirname); process.exitCode = 1;\n`;

  it('is not decided by review.mjs: run directly, it never hands over to another copy', async () => {
    const withGate = commit('scripts/review.mjs', stub('ANOTHER GATE'));
    markLive(withGate);
    commit('a.txt', 'two\n');
    expect((await gate()).code).toBe(0);
    rmSync(join(repo, '.last-deployed-sha'));
    const named = await gate({ EXOCORTEX_REVIEW_BASE: withGate });
    expect(named.code).toBe(0);
    expect(named.output).not.toContain('ANOTHER GATE');
    expect(calls()).toHaveLength(1);
  });

  /**
   * deploy.sh's launcher, cut out of the script between its markers and run
   * on its own in the throwaway repository, as deploy.sh would run it.
   */
  function launch(previous: string, extra: Record<string, string> = {}): Promise<Outcome> {
    const deploy = readFileSync(join(repoRoot, 'scripts', 'deploy.sh'), 'utf8');
    const begin = deploy.indexOf('# >>> review gate launcher');
    const end = deploy.indexOf('# <<< review gate launcher');
    const harness = `set -euo pipefail
info() { echo "$1"; }
warn() { echo "$1" >&2; }
PREVIOUS='${previous}'
HEAD_SHA="$(git rev-parse HEAD)"
${deploy.slice(begin, end)}
run_review_gate
echo "status=$REVIEW_STATUS copy=[$REVIEW_COPY]"
`;
    return new Promise((resolve) => {
      execFile(
        'bash',
        ['-c', harness],
        {
          cwd: repo,
          env: {
            NODE_ENV: 'test',
            PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
            HOME: root,
            ...extra,
          },
        },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
          resolve({ code, output: `${stdout}${stderr}` });
        },
      );
    });
  }

  it('deploy.sh runs the live commit’s gate from a copy it removes afterwards', async () => {
    const live = commit('scripts/review.mjs', stub('THE LIVE GATE'));
    commit('scripts/review.mjs', stub('THE NEW GATE'));
    const outcome = await launch(live);
    expect(outcome.output).toContain(`THE LIVE GATE in ${repo} for ${head()}`);
    expect(outcome.output).not.toContain('THE NEW GATE');
    expect(outcome.output).toContain('status=1 copy=[]');
    const copy = /from (\S+)\/scripts/u.exec(outcome.output)?.[1] ?? '';
    expect(copy.startsWith(join(tmpdir(), 'exocortex-review-gate-'))).toBe(true);
    expect(existsSync(copy)).toBe(false);
  });

  it('deploy.sh runs this commit’s gate only when the live commit has none', async () => {
    const live = head();
    const named = commit('scripts/review.mjs', stub('A NAMED GATE'));
    commit('scripts/review.mjs', stub('THE NEW GATE'));
    // A base named by hand never chooses the gate; only the marker does.
    const outcome = await launch(live, { EXOCORTEX_REVIEW_BASE: named });
    expect(outcome.output).toContain(`THE NEW GATE in ${repo}`);
    expect(outcome.output).not.toContain('A NAMED GATE');
    expect((await launch('')).output).toContain('THE NEW GATE');
  });

  it('deploy.sh removes its copy also when TMPDIR ends in a slash', async () => {
    const live = commit('scripts/review.mjs', stub('THE LIVE GATE'));
    commit('a.txt', 'two\n');
    const outcome = await launch(live, { TMPDIR: `${tmpdir()}/` });
    expect(outcome.output).toContain('THE LIVE GATE');
    const copy = /from (\S+)\/scripts/u.exec(outcome.output)?.[1] ?? '';
    expect(copy.startsWith(join(tmpdir(), 'exocortex-review-gate-'))).toBe(true);
    expect(existsSync(copy)).toBe(false);
  });

  it('deploy.sh removes only the directory it made', async () => {
    const elsewhere = join(root, 'exocortex-review-gate-elsewhere');
    mkdirSync(elsewhere);
    const deploy = readFileSync(join(repoRoot, 'scripts', 'deploy.sh'), 'utf8');
    const begin = deploy.indexOf('# >>> review gate launcher');
    const end = deploy.indexOf('# <<< review gate launcher');
    execFileSync(
      'bash',
      [
        '-c',
        `warn() { :; }\n${deploy.slice(begin, end)}\nREVIEW_COPY='${elsewhere}'\nremove_review_copy`,
      ],
      { env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '/usr/bin:/bin', TMPDIR: tmpdir() } },
    );
    expect(existsSync(elsewhere)).toBe(true);
  });
});

describe('an answer that is no verdict', () => {
  beforeEach(() => {
    markLive(head());
    commit('a.txt', 'two\n');
  });

  const unreadable: [string, () => void][] = [
    ['broken JSON', () => answerWith('{"subtype": "success", "structured_')],
    [
      'an error result',
      () => answerWith(envelope(approve, { is_error: true, subtype: 'error_during_execution' })),
    ],
    ['a non-zero exit', () => answerWith(envelope(approve), 1)],
    ['an approval with a blocker', () => answerWith(envelope({ ...blocked, verdict: 'approve' }))],
    [
      'a refusal without a blocker',
      () => answerWith(envelope({ ...approve, verdict: 'changes_required' })),
    ],
    [
      'an unknown severity',
      () =>
        answerWith(
          envelope({
            ...approve,
            findings: [{ severity: 'major', file: 'a', line: 1, summary: 's' }],
          }),
        ),
    ],
  ];

  it.each(unreadable)('is not an approval: %s', async (_name, prepare) => {
    prepare();
    const outcome = await gate();
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('no readable verdict');
    expect(verdictFiles()).toEqual([]);
    expect(readdirSync(reviews).some((name) => name.includes('.unreadable-'))).toBe(true);

    // Not kept, so the next deploy asks again.
    answerWith(envelope(approve));
    expect((await gate()).code).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it('is not an approval when the reviewer runs out of time', async () => {
    answerWith(envelope(approve), 0, 20);
    const started = Date.now();
    const outcome = await gate({ EXOCORTEX_REVIEW_TIMEOUT_SECONDS: '1' });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('did not finish');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(verdictFiles()).toEqual([]);
  });

  it('is not an approval when it is interrupted, and ends the reviewer with it', async () => {
    answerWith(envelope(approve), 0, 30);
    const running = start();
    const pidFile = join(root, 'claude.pid');
    for (let tries = 0; tries < 100 && !existsSync(join(root, 'calls.jsonl')); tries += 1) {
      await new Promise((wait) => setTimeout(wait, 100));
    }
    running.child.kill('SIGTERM');
    const outcome = await running.done;
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('interrupted');
    const reviewer = Number.parseInt(readFileSync(pidFile, 'utf8'), 10);
    await new Promise((wait) => setTimeout(wait, 300));
    expect(() => process.kill(reviewer, 0)).toThrow();
    expect(existsSync(dirname(calls()[0]?.cwd ?? '/'))).toBe(false);
    expect(verdictFiles()).toEqual([]);
  });

  it.each(['7200', '0', 'soon'])(
    'is no verdict when the time limit is not one the gate allows: %s',
    async (limit) => {
      const outcome = await gate({ EXOCORTEX_REVIEW_TIMEOUT_SECONDS: limit });
      expect(outcome.code).toBe(2);
      expect(outcome.output).toContain('between 1 and 3600');
      expect(calls()).toEqual([]);
    },
  );

  it('is no verdict, not "changes required", when the gate itself fails', async () => {
    // The state directory's parent is a file: the gate cannot keep a verdict.
    writeFileSync(join(root, 'state-file'), '');
    const outcome = await gate({ XDG_STATE_HOME: join(root, 'state-file') });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('The review gate failed');
  });

  it('fences a diff full of backticks', async () => {
    commit('notes.md', `${'`'.repeat(5000)}\n${'` '.repeat(40_000)}\n`);
    expect((await gate()).code).toBe(0);
    expect(readFileSync(join(root, 'prompt.txt'), 'utf8')).toContain('`'.repeat(5001));
  });
});

describe('the emergency switch', () => {
  it('needs a reason', async () => {
    commit('a.txt', 'two\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BYPASS: '   ' });
    expect(outcome.code).toBe(2);
    expect(outcome.output).toContain('takes a reason');
    expect(calls()).toEqual([]);
  });

  it('skips the review, records why and tells Johanna without the reason', async () => {
    const live = head();
    markLive(live);
    const unreviewed = commit('a.txt', 'two\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BYPASS: 'the login is down for everybody' });
    expect(outcome.code).toBe(0);
    expect(calls()).toEqual([]);

    expect(statSync(join(reviews, 'protocol.log')).mode & 0o777).toBe(0o600);
    expect(protocol()[0]).toEqual([
      'bypass',
      unreviewed,
      live,
      gitIn('rev-parse', 'HEAD^{tree}'),
      'the login is down for everybody',
    ]);

    // eXocortex had no token here, so Hermes carried it.
    const told = readFileSync(join(root, 'hermes.log'), 'utf8');
    expect(told).toContain(unreviewed.slice(0, 12));
    expect(told).not.toContain('login is down');
  });

  it('works without a marker', async () => {
    commit('a.txt', 'two\n');
    const outcome = await gate({ EXOCORTEX_REVIEW_BYPASS: 'first deploy after a restore' });
    expect(outcome.code).toBe(0);
    expect(protocol()[0]?.[2]).toBe('-');
  });
});

describe('deploy.sh', () => {
  const deploy = readFileSync(join(repoRoot, 'scripts', 'deploy.sh'), 'utf8');
  const at = (text: string): number => deploy.indexOf(text);

  it('asks the gate about the commit it rolls out, after the build and before any change', () => {
    const review = at('\nrun_review_gate\n');
    expect(deploy).toContain('EXOCORTEX_REVIEW_HEAD="$HEAD_SHA" node "$gate"');
    expect(review).toBeGreaterThan(at('bash scripts/build.sh'));
    expect(review).toBeLessThan(at('pnpm db:migrate'));
    expect(review).toBeLessThan(at('if [ "$DRY_RUN" -eq 1 ]; then\n  step "Dry run"'));
  });

  it('stops on every status but 0, and calls only 1 "changes required"', () => {
    const start = at('case $REVIEW_STATUS in');
    const mapping = deploy.slice(start, deploy.indexOf('esac', start));
    expect(mapping).toMatch(/0\) ;;/u);
    expect(mapping).toMatch(/1\) fail "The reviewer asked for changes/u);
    expect(mapping).toMatch(/\*\) fail "No review verdict/u);
  });

  it('takes the marker only as a full commit name', () => {
    expect(deploy).toContain('[[ "$PREVIOUS" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e');
  });

  it('takes the deploy lock before anything else', () => {
    expect(deploy).toMatch(/flock -n 9 \|\| fail/u);
    expect(at('flock -n 9')).toBeLessThan(at('step "Step 0'));
  });

  it('chooses the gate by the marker alone', () => {
    const launcher = deploy.slice(
      at('# >>> review gate launcher'),
      at('# <<< review gate launcher'),
    );
    expect(launcher).toContain('git cat-file -e "$PREVIOUS:scripts/review.mjs"');
    expect(launcher).not.toContain('EXOCORTEX_REVIEW_BASE');
    for (const assignment of deploy.match(/^\s*PREVIOUS=.*$/gmu) ?? []) {
      expect(assignment).toMatch(/PREVIOUS="(\$\(tr -d '\[:space:\]' < "\$MARKER"\))?"/u);
    }
  });

  it('checks before every step that changes the live system that HEAD did not move', () => {
    for (const step of [
      'step "Step 3 — database migrations"',
      'step "Step 4 — model registry"',
      'step "Step 5 — nginx"',
      'step "Step 5c — web release"',
      'step "Step 5d — systemd units"',
      'step "Step 5e — container broker"',
      'step "Step 5f — Claude Code guard"',
      'step "Step 5g — push hook"',
      'step "Step 6 — restart the four units"',
    ]) {
      const start = at(step);
      expect(start).toBeGreaterThan(0);
      expect(deploy.slice(start, start + 400)).toContain('refuse_if_moved');
    }
  });
});
