/**
 * The reviewer of the review gate (`scripts/review.mjs`, issue #422): a fresh
 * `claude -p` in a throwaway copy of the commit that can read and do nothing
 * else.
 *
 * Why a tree of its own and no shell. The reviewer's file tools are confined
 * to its working directory, so the directory decides what it can read: a copy
 * of the commit under review, written straight from git's objects into a
 * directory of its own under the temporary directory. It holds the tracked
 * files and nothing else (no `.env`, no build output, no other ignored file),
 * plus the review material written into it below. No checkout is involved,
 * so no hook, filter or attribute of the commit under review runs or decides
 * what is written; a symbolic link arrives as a file holding its target.
 *
 * It gets no Bash at all: an allowlist of read-only git commands is not
 * read-only, because several git options name a file to read or write, and
 * git accepts short options stacked into one word, which no pattern over the
 * command line can tell apart from a harmless one. So everything git would
 * have told it is prepared beforehand: the diff, the commits with their
 * messages, the stat, and the changed files as the base has them.
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

import { git, gitCall, removeOwnTemporary, Undecided } from './lib.mjs';

/** The directory inside the reviewer's tree that holds what it is given. */
export const MATERIAL_DIR = 'review-material';
/** A diff up to this size is also put into the prompt itself. */
const INLINE_DIFF_LIMIT = 100_000;
/** More changed files than this and the base copies are left out (the diff still has them). */
const BASE_COPY_LIMIT = 2_000;
const TREE_PREFIX = 'exocortex-review-tree-';
/** Seconds after which a tree whose run cannot be asked counts as left behind. */
const STALE_AFTER_SECONDS = 2 * 3600;
/** A tree younger than this is never touched: its run may still be setting it up. */
const YOUNG_SECONDS = 10 * 60;
/** Options that keep a diff from starting a configured program. */
const PLAIN_DIFF = ['--no-ext-diff', '--no-textconv'];

export const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['approve', 'changes_required'] },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          severity: { type: 'string', enum: ['blocker', 'should', 'nit'] },
          file: { type: 'string' },
          line: { type: ['integer', 'null'] },
          summary: { type: 'string' },
        },
        required: ['severity', 'file', 'line', 'summary'],
      },
    },
  },
  required: ['verdict', 'summary', 'findings'],
};

/**
 * The arguments `claude` runs with. Read, Grep and Glob, nothing else, in
 * `dontAsk` mode, which refuses any call that is not allowed (a path outside
 * the reviewer's tree included). No user, project or local settings: no hook,
 * plugin or permission of this machine and none from a `.claude/` inside the
 * change; no MCP server, no auto memory, no saved session.
 */
export function claudeArguments(model) {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(VERDICT_SCHEMA),
    '--tools',
    'Read,Grep,Glob',
    // The reviewer's tree has no .env; this holds should that ever change.
    '--disallowedTools',
    'Read(**/.env)',
    'Read(**/.env.*)',
    'Grep(**/.env)',
    'Grep(**/.env.*)',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--setting-sources',
    '',
    '--settings',
    JSON.stringify({ disableAllHooks: true, autoMemoryEnabled: false }),
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ];
}

/** What the reviewer's environment may carry over from the caller's; all else stays behind. */
const PASSED_ENVIRONMENT = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'TZ',
  'TMPDIR',
  'LANG',
  'LANGUAGE',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
  // How claude signs in: its configuration and credentials directory, a
  // long-lived token from `claude setup-token`, or an API key.
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
]);

/**
 * Built from an allowlist rather than by removing what is known to be in the
 * way: a deploy started inside a Claude Code session carries that session's
 * id, sockets and entrypoint, and whatever else a shell exported is none of
 * the reviewer's business. The memory hooks' own off switch is added as a
 * second lock behind `disableAllHooks`.
 */
export function reviewerEnvironment(source) {
  const result = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && (PASSED_ENVIRONMENT.has(name) || name.startsWith('LC_'))) {
      result[name] = value;
    }
  }
  return { ...result, EXOCORTEX_MEMORY_DISABLED: '1' };
}

/** Whether the process that made a tree is still running. */
function ownerAlive(parent) {
  try {
    const pid = Number.parseInt(readFileSync(join(parent, 'owner'), 'utf8'), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is merely somebody else's.
    return error?.code === 'EPERM';
  }
}

/**
 * Trees an interrupted run left behind: removed when the run that made it is
 * gone, or when it is older than any run could last. A tree of a run that is
 * still going is left alone.
 */
function removeStaleTrees() {
  const temporary = resolve(tmpdir());
  for (const name of readdirSync(temporary)) {
    if (!name.startsWith(TREE_PREFIX)) continue;
    const parent = join(temporary, name);
    try {
      const age = (Date.now() - statSync(parent).mtimeMs) / 1000;
      if (age < YOUNG_SECONDS) continue;
      if (!ownerAlive(parent) || age > STALE_AFTER_SECONDS) removeOwnTemporary(parent, TREE_PREFIX);
    } catch {
      // Gone already, or not ours to look at.
    }
  }
}

/** One blob after another out of `git cat-file --batch`. */
function* batchBlobs(output) {
  let offset = 0;
  while (offset < output.length) {
    const end = output.indexOf(10, offset);
    if (end < 0) return;
    const [sha, type, size] = output.subarray(offset, end).toString('utf8').split(' ');
    const length = Number.parseInt(size ?? '', 10);
    if (type === 'missing' || !Number.isInteger(length)) {
      throw new Undecided(`git could not hand over the object ${String(sha)}.`);
    }
    yield output.subarray(end + 1, end + 1 + length);
    offset = end + 1 + length + 1;
  }
}

/**
 * The files of `commit` (or only `paths` of it) under `target`, straight from
 * git's objects: no checkout, no hook, no filter, no attribute. Submodules are
 * left out, a symbolic link becomes a file holding its target.
 */
export function writeCommitFiles(commit, target, paths = []) {
  const listing = gitCall(['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths]);
  const listed = spawnSync('git', listing.args, { env: listing.env, maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) throw new Undecided(`git could not list the files of ${commit}.`);
  const entries = listed.stdout
    .toString('utf8')
    .split('\0')
    .map((entry) => /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/su.exec(entry))
    .filter((match) => match !== null && match[2] === 'blob');
  if (entries.length === 0) return 0;
  const batch = gitCall(['cat-file', '--batch']);
  const blobs = spawnSync('git', batch.args, {
    env: batch.env,
    input: `${entries.map((match) => match[3]).join('\n')}\n`,
    maxBuffer: 2 * 1024 * 1024 * 1024,
  });
  if (blobs.status !== 0) throw new Undecided(`git could not hand over the files of ${commit}.`);
  // A `.git` in any part of a path would put files where git, not the
  // reviewer, reads them; git refuses to check such a path out, and so does
  // this.
  const gitPart = entries.find((match) =>
    (match[4] ?? '').split('/').some((part) => part.toLowerCase() === '.git'),
  );
  if (gitPart) {
    throw new Undecided(`${commit} holds a path with a .git part: ${String(gitPart[4])}.`);
  }
  const root = resolve(target);
  let index = 0;
  for (const content of batchBlobs(blobs.stdout)) {
    const path = resolve(root, entries[index]?.[4] ?? '');
    index += 1;
    if (!path.startsWith(root + sep)) throw new Undecided(`A path in ${commit} leaves its tree.`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode: 0o644 });
  }
  if (index !== entries.length)
    throw new Undecided(`git handed over fewer files of ${commit} than it listed.`);
  return index;
}

/**
 * Runs `work(path)` in a copy of `head` of its own under the temporary
 * directory, which is always removed again. The directory names the process
 * that made it, so the next run can tell an abandoned one from a running one.
 */
export async function inReviewTree(head, work) {
  removeStaleTrees();
  const parent = mkdtempSync(join(tmpdir(), TREE_PREFIX));
  try {
    writeFileSync(join(parent, 'owner'), `${String(process.pid)}\n`);
    const tree = join(parent, 'tree');
    mkdirSync(tree);
    writeCommitFiles(head, tree);
    return await work(tree);
  } finally {
    removeOwnTemporary(parent, TREE_PREFIX);
  }
}

/** The changed files as the base has them, under `<material>/base/`. */
function writeBaseCopies(material, base, head) {
  const paths = git([
    'diff',
    ...PLAIN_DIFF,
    '--name-only',
    '--no-renames',
    '--diff-filter=MD',
    '-z',
    base,
    head,
  ])
    .raw.split('\0')
    .filter(Boolean);
  if (paths.length === 0) return 'No file existed before that the change modifies or deletes.';
  if (paths.length > BASE_COPY_LIMIT) {
    return `${String(paths.length)} files changed, too many to copy; the diff has them.`;
  }
  const target = join(material, 'base');
  mkdirSync(target);
  writeCommitFiles(base, target, paths);
  return `${String(paths.length)} file(s) the change modifies or deletes, as the base has them.`;
}

/** Writes what the reviewer reads into its tree. */
export function writeMaterial(tree, base, head) {
  const material = join(tree, MATERIAL_DIR);
  mkdirSync(material);
  const diff = git(['diff', ...PLAIN_DIFF, base, head]).raw;
  writeFileSync(join(material, 'diff.patch'), diff);
  writeFileSync(
    join(material, 'commits.txt'),
    git([
      'log',
      ...PLAIN_DIFF,
      '--reverse',
      '--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B',
      `${base}..${head}`,
    ]).raw,
  );
  writeFileSync(
    join(material, 'stat.txt'),
    git(['diff', ...PLAIN_DIFF, '--stat=120', base, head]).raw,
  );
  return { diff, baseCopies: writeBaseCopies(material, base, head) };
}

/** A fence longer than any run of backticks in `text`. */
function fenceFor(text) {
  let longest = 0;
  let run = 0;
  for (const character of text) {
    run = character === '`' ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The prompt: the template with the change filled in. */
export function buildPrompt(template, { base, head, diff, baseCopies }) {
  // The lockfile is in the material and the stat; its hunks are too long for the prompt.
  const shown = git(['diff', ...PLAIN_DIFF, base, head, '--', '.', ':(exclude)pnpm-lock.yaml']).raw;
  const fence = fenceFor(shown);
  const values = {
    base,
    head,
    material: MATERIAL_DIR,
    baseCopies,
    commits: git(['log', '--reverse', '--format=%h %s', `${base}..${head}`]).out || '(none)',
    stat: git(['diff', ...PLAIN_DIFF, '--stat=120', base, head]).out || '(none)',
    diff:
      shown.length <= INLINE_DIFF_LIMIT
        ? `The diff without \`pnpm-lock.yaml\`, also in \`${MATERIAL_DIR}/diff.patch\`:\n\n${fence}diff\n${shown}${fence}\n`
        : `The diff is ${String(diff.length)} characters, too large to put here: read \`${MATERIAL_DIR}/diff.patch\`, a part at a time.\n`,
  };
  return template.replace(/\{\{(\w+)\}\}/gu, (whole, key) => values[key] ?? whole);
}

/** The template file of a checkout, for the case that the base has none. */
export function readTemplate(root) {
  return readFileSync(join(root, 'scripts', 'review', 'prompt.md'), 'utf8');
}

/** The longest a review may take; below `STALE_AFTER_SECONDS`, so no run takes a running review's copy for left. */
const MAX_TIMEOUT_SECONDS = 3600;

/**
 * The reviewer's time limit in seconds: 1800 unless the environment names one
 * between 1 and 3600. Anything else is refused rather than corrected, so a
 * deploy never runs on a limit other than the one it was given.
 */
export function reviewTimeoutSeconds() {
  const named = process.env.EXOCORTEX_REVIEW_TIMEOUT_SECONDS;
  if (named === undefined || named.trim() === '') return 1800;
  const seconds = /^\d+$/u.test(named.trim()) ? Number.parseInt(named, 10) : Number.NaN;
  if (!(seconds >= 1 && seconds <= MAX_TIMEOUT_SECONDS)) {
    throw new Undecided(
      `EXOCORTEX_REVIEW_TIMEOUT_SECONDS=${named} is not a number of seconds between 1 and ${String(MAX_TIMEOUT_SECONDS)}.`,
      `A copy older than ${String(STALE_AFTER_SECONDS)} s counts as left behind, so a review may not run that long.`,
    );
  }
  return seconds;
}

/**
 * Runs `claude` at `program` in `tree` with `prompt` on stdin, and resolves
 * with `{ status, stdout, timedOut, interrupted, error }`.
 *
 * The reviewer gets a process group of its own, and the time limit and an
 * interrupt of this process (Ctrl+C in the terminal, SIGTERM, SIGHUP) end the
 * whole group: first SIGTERM, then SIGKILL thirty seconds later. Either way the
 * run is no verdict.
 */
export function runReviewer(program, tree, prompt) {
  const limit = reviewTimeoutSeconds();
  return new Promise((done) => {
    const child = spawn(program, claudeArguments(process.env.EXOCORTEX_REVIEW_MODEL), {
      cwd: tree,
      env: reviewerEnvironment(process.env),
      detached: true,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const chunks = [];
    const outcome = { status: null, stdout: '', timedOut: false, interrupted: false, error: null };
    let killer = null;
    const end = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group is gone already.
      }
    };
    const stop = () => {
      end('SIGTERM');
      killer ??= setTimeout(() => end('SIGKILL'), 30_000);
    };
    const timer = setTimeout(() => {
      outcome.timedOut = true;
      stop();
    }, limit * 1000);
    const onSignal = () => {
      outcome.interrupted = true;
      stop();
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const signal of signals) process.on(signal, onSignal);
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stdin.on('error', () => {
      // A reviewer that exits before reading its prompt answers nothing.
    });
    child.stdin.end(prompt);
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      for (const signal of signals) process.off(signal, onSignal);
      done({ ...outcome, status, stdout: Buffer.concat(chunks).toString('utf8') });
    };
    child.on('error', (error) => {
      outcome.error = error;
      finish(null);
    });
    child.on('close', (status) => finish(status));
  });
}

const SEVERITIES = new Set(['blocker', 'should', 'nit']);

function validFinding(finding) {
  return (
    finding !== null &&
    typeof finding === 'object' &&
    SEVERITIES.has(finding.severity) &&
    typeof finding.file === 'string' &&
    (finding.line === null || Number.isInteger(finding.line)) &&
    typeof finding.summary === 'string'
  );
}

/**
 * The verdict in a structured answer, or null. Strict on purpose: only a
 * well-formed and consistent answer counts, `changes_required` exactly when a
 * finding is a blocker.
 */
export function readVerdict(answer) {
  if (!answer || typeof answer !== 'object') return null;
  const { verdict, summary, findings } = answer;
  if (!['approve', 'changes_required'].includes(verdict)) return null;
  if (typeof summary !== 'string' || !Array.isArray(findings) || !findings.every(validFinding)) {
    return null;
  }
  const blocked = findings.some((finding) => finding.severity === 'blocker');
  if (blocked !== (verdict === 'changes_required')) return null;
  return { verdict, summary, findings };
}

/** Whether an error answer says the reviewer is not signed in (any more). */
function signInProblem(envelope) {
  if (envelope.api_error_status === 401 || envelope.api_error_status === 403) return true;
  const text = `${String(envelope.api_error ?? '')} ${String(envelope.result ?? '')}`;
  return /no_credential|authentication|not logged in|\/login|oauth token|token has expired|invalid api key/iu.test(
    text,
  );
}

/**
 * What `claude -p --output-format json` printed: `{ verdict }`, or
 * `{ problem: 'sign-in' | 'unreadable' }`.
 */
export function readAnswer(stdout) {
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    return { problem: 'unreadable' };
  }
  if (!envelope || typeof envelope !== 'object') return { problem: 'unreadable' };
  if (envelope.is_error === true)
    return { problem: signInProblem(envelope) ? 'sign-in' : 'unreadable' };
  if (envelope.subtype !== 'success') return { problem: 'unreadable' };
  let answer = envelope.structured_output;
  if (answer === undefined && typeof envelope.result === 'string') {
    try {
      answer = JSON.parse(envelope.result);
    } catch {
      return { problem: 'unreadable' };
    }
  }
  const verdict = readVerdict(answer);
  return verdict ? { verdict } : { problem: 'unreadable' };
}
