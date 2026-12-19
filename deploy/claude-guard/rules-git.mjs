/**
 * git and gh (issue #422): no skipped or redirected hooks, no force push onto
 * master, no push past this checkout, nothing written to GitHub that is not
 * a push from it, and (issue #419) no CI watch without an end.
 */

import { spawnSync } from 'node:child_process';

import { M, refuse } from './messages.mjs';
import { pathOf, realpathish, within } from './paths.mjs';
import { splitOptions } from './words.mjs';

export const GIT_SENSITIVE =
  /^(GIT_CONFIG[A-Z_0-9]*|GIT_DIR|GIT_COMMON_DIR|GIT_EXEC_PATH|GIT_WORK_TREE|PATH|HOME|XDG_CONFIG_HOME)$/;

const GIT_VALUED = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--config-env',
  '--super-prefix',
  '--list-cmds',
]);
const GIT_WRITES = new Set([
  'push',
  'commit',
  'merge',
  'rebase',
  'am',
  'cherry-pick',
  'revert',
  'pull',
]);

/** The options before git's subcommand, and the directory it works in. */
function gitGlobals(args, ctx) {
  const globals = [];
  let dir = ctx.cwd;
  let i = 0;
  for (; i < args.length && args[i].text.startsWith('-'); i++) {
    const t = args[i].text;
    if (GIT_VALUED.has(t)) {
      globals.push({ name: t, value: args[i + 1]?.text ?? '' });
      if (t === '-C' && args[i + 1]) dir = pathOf(args[i + 1], ctx).paths?.[0] ?? null;
      i++;
    } else {
      const eq = t.indexOf('=');
      globals.push({ name: eq > 0 ? t.slice(0, eq) : t, value: eq > 0 ? t.slice(eq + 1) : '' });
    }
  }
  return { globals, dir, sub: args[i]?.text, subArgs: args.slice(i + 1) };
}

const VALUED_SHORT = new Set(['m', 'F', 'C', 'c', 't']);
const VALUED_LONG = new Set([
  '--message',
  '--file',
  '--reuse-message',
  '--reedit-message',
  '--template',
  '--author',
  '--date',
  '--fixup',
  '--squash',
  '--cleanup',
  '--trailer',
  '--pathspec-from-file',
]);

/** `-n` is `--no-verify` for commit. Short options stack; one that takes a value ends the cluster. */
function checkCommitShortN(words) {
  for (let k = 0; k < words.length && words[k] !== '--'; k++) {
    const w = words[k];
    if (VALUED_LONG.has(w)) k++;
    else if (/^-[a-zA-Z]+$/.test(w)) {
      const cluster = w.slice(1);
      const valuedAt = [...cluster].findIndex((ch) => VALUED_SHORT.has(ch));
      const flags = valuedAt < 0 ? cluster : cluster.slice(0, valuedAt + 1);
      if (flags.includes('n')) refuse(M.noVerify);
      if (valuedAt === cluster.length - 1) k++;
    }
  }
}

function checkGitConfig(words) {
  const valued = new Set(['-f', '--file', '--blob', '--type', '--default', '--value', '--comment']);
  const operands = [];
  for (let k = 0; k < words.length; k++) {
    if (valued.has(words[k])) k++;
    else if (!words[k].startsWith('-')) operands.push(words[k]);
  }
  if (words.some((w) => w === '-e' || w === '--edit') || operands[0] === 'edit')
    refuse(M.hooksPath);
  const writeFlag =
    words.some((w) =>
      [
        '--unset',
        '--unset-all',
        '--add',
        '--replace-all',
        '--remove-section',
        '--rename-section',
      ].includes(w),
    ) || ['set', 'unset', 'rename-section', 'remove-section'].includes(operands[0]);
  const reading =
    words.some((w) =>
      ['--get', '--get-all', '--get-regexp', '-l', '--list', '--get-urlmatch'].includes(w),
    ) ||
    ['get', 'list'].includes(operands[0]) ||
    (!writeFlag && operands.length === 1);
  if (reading) return;
  const sectionCore =
    words.some((w) => /^core$/i.test(w)) && words.some((w) => /--(remove|rename)-section/.test(w));
  if (sectionCore || words.some((w) => /hookspath/i.test(w) || w.includes('--no-verify')))
    refuse(M.hooksPath);
}

function pushShape(subArgs) {
  const { options, operands } = splitOptions(
    subArgs,
    new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']),
  );
  const names = options.map((o) => o.name);
  const cluster = (letter) => names.some((n) => /^-[a-zA-Z]+$/.test(n) && n.includes(letter));
  const refspecs = operands.slice(1).map((a) => a.text);
  const destinations = refspecs.map((r) => {
    const spec = r.replace(/^\+/, '');
    return (spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec).replace(
      /^refs\/heads\//,
      '',
    );
  });
  return {
    remote: operands[0],
    refspecs,
    destinations,
    force:
      cluster('f') ||
      names.some((n) => /^--(force|force-with-lease|force-if-includes|mirror)(=|$)/.test(n)) ||
      refspecs.some((r) => r.startsWith('+')),
    deleting: cluster('d') || names.includes('--delete') || refspecs.some((r) => r.startsWith(':')),
    all: names.some((n) => ['--all', '--branches', '--mirror'].includes(n)),
  };
}

function remoteUrl(remote, dir, ctx) {
  if (remote && /[:/]/.test(remote.text)) return remote.text;
  if (!dir) return null;
  const name = remote && !remote.dynamic ? remote.text : 'origin';
  const r = spawnSync('git', ['-C', dir, 'remote', 'get-url', '--push', name], {
    encoding: 'utf8',
    timeout: 2000,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: ctx.env.home,
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

function checkPush(subArgs, dir, ctx) {
  const push = pushShape(subArgs);
  const touchesMaster =
    push.refspecs.length === 0 ||
    push.all ||
    push.destinations.some((d) => ['master', 'HEAD', '@', ''].includes(d) || /[*$]/.test(d));
  if (push.force && touchesMaster) refuse(M.forcePush);
  if (push.deleting && push.destinations.includes('master')) refuse(M.forcePush);
  // From another clone or directory, the push hook of this checkout does not run.
  if (dir && within(realpathish(dir), ctx.env.repo)) return;
  const url = remoteUrl(push.remote, dir, ctx);
  if (url && /github\.com[:/]+HannaPanda\/exocortex(\.git)?\/?$/i.test(url)) refuse(M.foreignPush);
}

function checkGit(args, prefixAssigns, _meta, ctx) {
  const { globals, dir, sub, subArgs } = gitGlobals(args, ctx);
  if (
    globals.some(
      (g) =>
        ['-c', '--config-env'].includes(g.name) &&
        (/hookspath/i.test(g.value) || g.value.includes('--no-verify')),
    )
  )
    refuse(M.hooksPath);
  const words = subArgs.map((a) => a.text);
  // --no-verify and any abbreviation of it git accepts.
  if (words.some((w) => w.length >= 6 && '--no-verify'.startsWith(w))) refuse(M.noVerify);
  if (sub === 'commit') checkCommitShortN(words);
  if (sub === 'config') checkGitConfig(words);
  if (sub === 'clean' && words.some((w) => /^-[a-zA-Z]*[xX]/.test(w))) refuse(M.gitClean);
  if (sub === 'stash' && words.some((w) => w === '--all' || /^-[a-zA-Z]*a/.test(w)))
    refuse(M.gitClean);
  if (GIT_WRITES.has(sub)) {
    ctx.info.gitWrites = true;
    if (globals.some((g) => ['--git-dir', '--exec-path', '--work-tree'].includes(g.name)))
      refuse(M.gitEnv);
    if (prefixAssigns.some((name) => GIT_SENSITIVE.test(name))) refuse(M.gitEnv);
  }
  if (sub === 'push') checkPush(subArgs, dir, ctx);
}

function checkGhCommit(args) {
  args.forEach((a, i) => {
    let value = null;
    if ((a.text === '--commit' || a.text === '-c') && args[i + 1]) value = args[i + 1];
    else if (a.text.startsWith('--commit=')) value = { ...a, text: a.text.slice(9), subs: a.subs };
    if (!value) return;
    if (value.subs.length) {
      if (value.subs.flat().some((t) => t.type === 'word' && t.text.startsWith('--short')))
        refuse(M.ghCommit);
      return;
    }
    if (!value.dynamic && !/^[0-9a-f]{40}$/i.test(value.text)) refuse(M.ghCommit);
  });
}

const GH_WRITE_ENDPOINT =
  /(git\/refs|\/contents\/|\/merges\b|\/pulls\/[^/]+\/merge|\/branches\/[^/]+\/(rename|protection)|git\/commits|git\/trees)/;

function checkGhApi(words) {
  const at = words.findIndex((w) => w === '-X' || w === '--method');
  const inline = words.find((w) => /^--method=|^-X./.test(w));
  const method = (
    (at >= 0 ? words[at + 1] : inline?.replace(/^--method=|^-X/, '')) ?? ''
  ).toUpperCase();
  const fields = words.some(
    (w) =>
      /^(-f|-F|--field|--raw-field|--input)$/.test(w) ||
      /^--(field|raw-field|input)=/.test(w) ||
      /^-[fF]./.test(w),
  );
  const writes = method ? !['GET', 'HEAD'].includes(method) : fields;
  const endpoint = words.find((w, k) => k > 0 && !w.startsWith('-') && w.includes('/')) ?? '';
  if (writes && GH_WRITE_ENDPOINT.test(endpoint)) refuse(M.ghWrite);
}

function checkGh(args, _prefix, _meta, ctx) {
  const words = args.map((a) => a.text);
  const [group, action] = words.filter((w) => !w.startsWith('-'));
  const bounded = ctx.underTimeout || ctx.tool === 'Monitor';
  if (group === 'pr' && action === 'merge') refuse(M.ghWrite);
  if (
    !bounded &&
    ((group === 'run' && action === 'watch') ||
      (group === 'pr' && action === 'checks' && words.includes('--watch')))
  )
    refuse(M.ghWatch);
  if (group === 'run') checkGhCommit(args);
  if (group === 'api') checkGhApi(words);
}

export const gitRules = new Map([
  ['git', checkGit],
  ['gh', checkGh],
]);
