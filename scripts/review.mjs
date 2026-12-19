#!/usr/bin/env node
/**
 * The review gate of `scripts/deploy.sh` (issue #422): nothing goes live that a
 * separate Claude process, without the author's context, has not read and
 * approved.
 *
 *   node scripts/review.mjs        decide for the HEAD of the repository in
 *                                  the current directory
 *
 * What is reviewed is `git diff <base> HEAD`, where the base is the commit that
 * is live now: `.last-deployed-sha`, which `deploy.sh` writes as its last act.
 *
 *   * Which copy of this gate runs is decided by `deploy.sh`, not here: when
 *     the live commit has a gate, `deploy.sh` takes `scripts/` and `deploy/`
 *     out of it and runs that copy, so the gate's code and instructions are
 *     the live ones. This file only reads the template from the base. Run by
 *     hand, it is whatever copy was started. The gate trusts files and
 *     environment variables the deploying user can write, and the commit
 *     being rolled out runs as that user before it; S2 and S3 of #422 close
 *     that for agents.
 *   * HEAD is the base, or has the base's tree: nothing new goes live.
 *   * No marker, or one naming a commit this repository does not know:
 *     refused. `EXOCORTEX_REVIEW_BASE=<sha>` names the base by hand. It has to
 *     be an ancestor of HEAD with another tree, and with a readable marker the
 *     marker or an ancestor of it (it widens the review, never narrows it).
 *     Using it is recorded and reported like the emergency switch.
 *   * `EXOCORTEX_REVIEW_HEAD=<sha>` (deploy.sh passes the commit it is rolling
 *     out): when HEAD is another commit, there is no verdict.
 *   * A verdict is bound to the base, HEAD's tree and the commit messages, and
 *     kept outside the repository in
 *     `${XDG_STATE_HOME:-~/.local/state}/exocortex/reviews/` (mode 600: it can
 *     describe an open gap, rule 17). The same question is never asked twice,
 *     whatever the answer was: a deploy that fails later costs no second
 *     review, and asking again cannot turn a refusal into an approval.
 *   * The reviewer is `claude -p` in a throwaway copy with read-only tools
 *     (`scripts/review/reviewer.mjs` says how and why). Anything that is not a
 *     consistent structured verdict is no approval and is not kept.
 *
 * Exit status: 0 may go live (approved, nothing to review, or bypassed),
 * 1 changes required, 2 no verdict (for any reason, an unexpected error
 * included).
 *
 * Environment, read from the shell of whoever deploys (no `.env`):
 *
 *   EXOCORTEX_REVIEW_BASE             the base, when the marker cannot say
 *   EXOCORTEX_REVIEW_HEAD             the commit that is meant to be reviewed
 *   EXOCORTEX_REVIEW_MODEL            `--model` for the reviewer; default: the
 *                                     account's default
 *   EXOCORTEX_REVIEW_TIMEOUT_SECONDS  default 1800, at most 3600 (a larger
 *                                     value is no verdict: the next run may
 *                                     take a tree older than that for left)
 *   EXOCORTEX_REVIEW_BYPASS="<why>"   the emergency switch: no review. Only
 *                                     with a reason, written to `protocol.log`
 *                                     beside the verdicts and reported to
 *                                     Johanna through `deploy/notify-lib.sh`
 *                                     (Hermes when that fails)
 *
 * `claude` and `hermes` are found in PATH, then in `~/.local/bin`.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { c, info, ok, warn } from './lib/gate-log.mjs';
import {
  commitOf,
  findProgram,
  git,
  isAncestor,
  treeOf,
  Undecided,
  writePrivate,
} from './review/lib.mjs';
import {
  buildPrompt,
  inReviewTree,
  readAnswer,
  readTemplate,
  readVerdict,
  reviewTimeoutSeconds,
  runReviewer,
  writeMaterial,
} from './review/reviewer.mjs';

const scriptRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXIT = { pass: 0, changesRequired: 1, undecided: 2 };
const TEMPLATE_PATH = 'scripts/review/prompt.md';

function stateDirectory() {
  const base = process.env.XDG_STATE_HOME || join(process.env.HOME || homedir(), '.local', 'state');
  const dir = join(base, 'exocortex', 'reviews');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** The marker's commit, or why there is none. */
function markerCommit(root) {
  const path = join(root, '.last-deployed-sha');
  if (!existsSync(path)) return { sha: null, why: 'There is no .last-deployed-sha yet.' };
  const named = readFileSync(path, 'utf8').trim();
  // A full commit name only, the same check deploy.sh makes.
  const sha = /^[0-9a-f]{40}$/u.test(named) ? commitOf(named) : null;
  if (!sha) {
    return {
      sha: null,
      why: `.last-deployed-sha names ${named || 'nothing'}, which is not a full commit name this repository has.`,
    };
  }
  return { sha, why: null };
}

/** A base named by hand, checked. Throws `Undecided` for one that would narrow the review. */
function namedBase(override, head, marker) {
  const named = commitOf(override.trim());
  if (!named) throw new Undecided(`EXOCORTEX_REVIEW_BASE=${override} is not a commit here.`);
  const narrowing = 'A base named by hand may widen the review, never narrow it.';
  if (named === head || !isAncestor(named, head)) {
    throw new Undecided(`EXOCORTEX_REVIEW_BASE=${override} is not an ancestor of HEAD.`, narrowing);
  }
  if (treeOf(named) === treeOf(head)) {
    throw new Undecided(`EXOCORTEX_REVIEW_BASE=${override} has HEAD's tree.`, narrowing);
  }
  if (marker.sha && !isAncestor(named, marker.sha)) {
    throw new Undecided(
      `EXOCORTEX_REVIEW_BASE=${override} is not the live commit or one before it.`,
      `${narrowing} Leave it unset to review from the live commit.`,
    );
  }
  return named;
}

/** The commit the change is measured against, and whether it was named by hand. */
function resolveBase(root, head) {
  const marker = markerCommit(root);
  const override = process.env.EXOCORTEX_REVIEW_BASE;
  if (override !== undefined && override.trim() !== '') {
    return { base: namedBase(override, head, marker), named: true, marker: marker.sha };
  }
  if (marker.sha) return { base: marker.sha, named: false, marker: marker.sha };
  throw new Undecided(
    `No base to review from. ${marker.why}`,
    'Name the commit that is live now: EXOCORTEX_REVIEW_BASE=<sha> bash scripts/deploy.sh. The whole change since that commit is reviewed, and the base you named is recorded and reported.',
  );
}

/** Tells Johanna, without any detail of what was or was not reviewed. */
function tellJohanna(root, title, body) {
  const viaExocortex = spawnSync(
    'bash',
    [
      '-c',
      '. "$1/deploy/notify-lib.sh" && printf "%s" "$2" | exocortex_notify "$3" "" deploy-review',
      'notify',
      scriptRoot,
      body,
      title,
    ],
    {
      env: {
        ...process.env,
        // The token is in the checkout's .env, also when this gate runs from
        // a copy taken out of the live commit.
        EXOCORTEX_NOTIFY_ROOT: root,
        EXOCORTEX_NOTIFY_WAIT: '30',
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  if (viaExocortex.status === 0) return 'exocortex';
  const hermes = findProgram('hermes');
  if (!hermes) return 'nobody';
  const sent = spawnSync(hermes, ['send', '--to', 'telegram', '--subject', title, body], {
    encoding: 'utf8',
  });
  return /^Sent/mu.test(sent.stdout ?? '') ? 'hermes' : 'nobody';
}

/** One line in the protocol beside the verdicts, and a message to Johanna. */
function record(root, dir, entry) {
  const log = join(dir, 'protocol.log');
  const line = [new Date().toISOString(), ...entry.fields.map((field) => field ?? '-')];
  appendFileSync(log, `${line.join('\t')}\n`, { mode: 0o600 });
  chmodSync(log, 0o600);
  const reached = tellJohanna(root, entry.title, entry.body);
  appendFileSync(log, `${new Date().toISOString()}\treported\t${reached}\n`);
  if (reached === 'nobody') warn('Johanna could not be told; the protocol has it.');
  info(`Recorded in ${log}, reported through ${reached}.`);
}

function bypass(root, dir, head, reason) {
  if (!reason.trim()) {
    throw new Undecided(
      'EXOCORTEX_REVIEW_BYPASS is set but empty.',
      'The emergency switch takes a reason: EXOCORTEX_REVIEW_BYPASS="<why this cannot wait for a review>".',
    );
  }
  let base = null;
  try {
    base = resolveBase(root, head).base;
  } catch {
    base = null;
  }
  warn(`No review: the emergency switch is set (${reason.trim()}).`);
  record(root, dir, {
    fields: ['bypass', head, base, treeOf(head), reason.trim().replace(/\s+/gu, ' ')],
    title: 'Deploy ohne Review (Notfallschalter)',
    body: `Auf ${hostname()} geht ${head.slice(0, 12)} ohne Review live${
      base ? ` (Basis ${base.slice(0, 12)})` : ''
    }. Die Begründung steht im Protokoll neben den Review-Urteilen.`,
  });
  return EXIT.pass;
}

function printFindings(verdict, path) {
  info(verdict.summary);
  for (const finding of verdict.findings) {
    const where = finding.line === null ? finding.file : `${finding.file}:${String(finding.line)}`;
    const label =
      finding.severity === 'blocker' ? c.red(finding.severity) : c.yellow(finding.severity);
    console.log(`  ${label} ${c.bold(where)}`);
    console.log(`    ${finding.summary.replace(/\n/gu, '\n    ')}`);
  }
  info(`Verdict: ${path}`);
}

function refuse(message, hint) {
  console.error(`${c.red('✗')} ${c.bold(message)}`);
  console.error(`  ${c.yellow('→')} ${hint}`);
  return EXIT.changesRequired;
}

/** A kept verdict for exactly this question, or null. */
function keptVerdict(path, key) {
  if (!existsSync(path)) return null;
  try {
    const kept = JSON.parse(readFileSync(path, 'utf8'));
    if (kept.base !== key.base || kept.tree !== key.tree || kept.messages !== key.messages) {
      return null;
    }
    return readVerdict(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** The reviewer's answer, or `Undecided` with the reason there is none. */
async function askReviewer(dir, key, head) {
  reviewTimeoutSeconds();
  const program = findProgram('claude');
  if (!program) {
    throw new Undecided(
      'There is no claude program to review with (not in PATH, not in ~/.local/bin).',
      'Install Claude Code for this user, or put it in PATH.',
    );
  }
  const atBase = git(['show', `${key.base}:${TEMPLATE_PATH}`]);
  const template = atBase.ok ? atBase.raw : readTemplate(scriptRoot);
  const commits = git(['rev-list', '--count', `${key.base}..${head}`]).out;
  info(
    `${commits} commit(s) since ${key.base.slice(0, 12)}, instructions from ${atBase.ok ? 'the live commit' : 'this checkout (the live commit has none)'}.`,
  );
  info(`Reviewer started ${new Date().toISOString()}; it takes minutes.`);
  const started = Date.now();
  const result = await inReviewTree(head, (tree) => {
    const material = writeMaterial(tree, key.base, head);
    const prompt = buildPrompt(template, { base: key.base, head, ...material });
    return runReviewer(program, tree, prompt);
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  if (result.error)
    throw new Undecided(`The reviewer could not be started: ${result.error.message}`);
  if (result.interrupted) throw new Undecided(`The review was interrupted (${String(seconds)} s).`);
  if (result.timedOut) {
    throw new Undecided(`The reviewer did not finish within its time (${String(seconds)} s).`);
  }
  const answer = readAnswer(result.stdout ?? '');
  if (answer.problem === 'sign-in') {
    throw new Undecided(
      'The reviewer is not signed in to Claude (any more).',
      'Start claude interactively as this user and sign in again (/login), then deploy again.',
    );
  }
  if (result.status !== 0 || !answer.verdict) {
    const raw = join(dir, `${key.base}-${key.tree}.unreadable-${String(Date.now())}.txt`);
    writePrivate(raw, result.stdout ?? '');
    throw new Undecided(
      `The reviewer gave no readable verdict (exit ${String(result.status)}, ${String(seconds)} s). That is no approval.`,
      `Its output: ${raw}. Run the deploy again to ask again.`,
    );
  }
  return { ...answer.verdict, seconds };
}

async function review(dir, key, head) {
  const path = join(dir, `${key.base}-${key.tree}-${key.messages}.json`);
  const kept = keptVerdict(path, key);
  if (kept?.verdict === 'approve') {
    ok(`Approved before, for this change on this base (${kept.reviewedAt}).`);
    info(`Verdict: ${path}`);
    return EXIT.pass;
  }
  if (kept) {
    printFindings(kept, path);
    return refuse(
      `Changes required, from the review of ${kept.reviewedAt}. The same change is not asked again.`,
      'Fix the blockers in a new commit. A finding that is wrong: delete the verdict file above by hand to ask again, or deploy with the emergency switch.',
    );
  }

  const answer = await askReviewer(dir, key, head);
  const verdict = {
    ...answer,
    ...key,
    head,
    reviewedAt: new Date().toISOString(),
    model: process.env.EXOCORTEX_REVIEW_MODEL || null,
  };
  writePrivate(path, `${JSON.stringify(verdict, null, 2)}\n`);
  printFindings(verdict, path);
  if (verdict.verdict === 'approve') {
    ok(`Approved by the reviewer (${String(answer.seconds)} s).`);
    return EXIT.pass;
  }
  return refuse(
    `Changes required (${String(answer.seconds)} s).`,
    'Fix the blockers in a new commit; a new change is reviewed afresh.',
  );
}

async function decide() {
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top.ok) throw new Undecided('Not inside a git repository.');
  const root = realpathSync(top.out);
  const dir = stateDirectory();
  const head = commitOf('HEAD');
  if (!head) throw new Undecided('HEAD names no commit.');
  const expected = process.env.EXOCORTEX_REVIEW_HEAD;
  if (expected !== undefined && commitOf(expected.trim() || '-') !== head) {
    throw new Undecided(
      `HEAD is ${head.slice(0, 12)}, not the commit being rolled out (${expected}).`,
      'Something committed or checked out while the deploy ran. Start the deploy again.',
    );
  }
  if (process.env.EXOCORTEX_REVIEW_BYPASS !== undefined) {
    return bypass(root, dir, head, process.env.EXOCORTEX_REVIEW_BYPASS);
  }

  const tree = treeOf(head);
  const { base, named, marker } = resolveBase(root, head);
  if (base === head || treeOf(base) === tree) {
    ok(`Nothing new since ${base.slice(0, 12)}: no review needed.`);
    return EXIT.pass;
  }
  if (git(['status', '--porcelain']).out !== '') {
    throw new Undecided(
      'The working tree is not clean.',
      'The verdict is bound to the committed tree, and the deploy rolls out the files on disk. Commit or stash first.',
    );
  }
  if (named) {
    warn(`The base is named by hand: ${base.slice(0, 12)}.`);
    record(root, dir, {
      fields: ['base', head, base, tree, marker ? `marker ${marker}` : 'no readable marker'],
      title: 'Deploy mit von Hand genannter Review-Basis',
      body: `Auf ${hostname()} wird ${head.slice(0, 12)} gegen die von Hand genannte Basis ${base.slice(0, 12)} reviewt.`,
    });
  }
  // The commit messages are public text too (rule 17), so a reworded commit
  // with the same tree is a new question.
  const messages = createHash('sha256')
    .update(git(['log', '--format=%B%x00', `${base}..${head}`]).raw)
    .digest('hex')
    .slice(0, 16);
  return await review(dir, { base, tree, messages }, head);
}

async function main() {
  try {
    return await decide();
  } catch (error) {
    // Whatever went wrong, it is no verdict: never the "changes required" of
    // exit 1, never an approval.
    const known = error instanceof Undecided;
    console.error(
      `${c.red('✗')} ${c.bold(known ? error.message : `The review gate failed: ${String(error?.stack ?? error)}`)}`,
    );
    if (known && error.hint) console.error(`  ${c.yellow('→')} ${error.hint}`);
    return EXIT.undecided;
  }
}

process.exitCode = await main();
