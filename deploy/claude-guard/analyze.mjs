/**
 * One shell command line, from text to decision: tokenize, find the simple
 * commands, follow each through its wrappers to the command that runs, apply
 * the rules, and finally judge what only the whole line shows (a loop and
 * what is in it, a deploy and the variables set before it).
 */

import { M, reasonOf, refuse } from './messages.mjs';
import { checkWrite, pathOf } from './paths.mjs';
import { fileRules } from './rules-files.mjs';
import { GIT_SENSITIVE, gitRules } from './rules-git.mjs';
import { privilegeRules } from './rules-privilege.mjs';
import { processRules } from './rules-processes.mjs';
import { structure } from './structure.mjs';
import { MAX_DEPTH, newWord, tokenize } from './tokenizer.mjs';
import {
  argumentsOf,
  commandName,
  DEPLOY_ENTRY,
  ESCALATORS,
  globbedName,
  isInterpreter,
  SHELLS,
} from './words.mjs';
import { interpreterInvocation, noteAssignment, shellInvocation, WRAPPERS } from './wrappers.mjs';

const DEPLOY_SENSITIVE =
  /^(PATH|HOME|XDG_[A-Z_]+|TMPDIR|TMP|TEMP|CLAUDE_CONFIG_DIR|NODE_OPTIONS|NODE_PATH|LD_PRELOAD|LD_LIBRARY_PATH|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|IFS|CDPATH|PS4|GIT_[A-Z_]+|PYTHONPATH|PYTHONSTARTUP)$/;

const RULES = new Map([...processRules, ...fileRules, ...gitRules, ...privilegeRules]);

/** The command at the front of `args` after its wrappers, with everything it implies. */
function invoke(args, prefixAssigns, meta, ctx) {
  // A command word that is a glob (`/usr/bin/s?do`) is taken as the name it can match.
  const globbed = globbedName(args[0]);
  if (globbed && !ESCALATORS.has(globbed)) refuse(M.kill);
  const name = globbed ?? commandName(args[0]);
  if (name === null) return;
  const rest = args.slice(1);
  if (WRAPPERS.has(name)) return WRAPPERS.get(name)(rest, prefixAssigns, meta, ctx);
  if (SHELLS.has(name)) return shellInvocation(rest, meta, ctx);
  if (isInterpreter(name)) return interpreterInvocation(name, rest, meta, ctx);
  if (DEPLOY_ENTRY.has(name)) ctx.info.deployCall = true;
  return RULES.get(name)?.(rest, prefixAssigns, meta, ctx);
}

/** A script inside the script: `bash -c`, `eval`, a command over ssh to this host. */
function nested(text, ctx) {
  if (ctx.depth >= MAX_DEPTH) throw new Error('zu tief verschachtelt');
  analyzeScript(text, { ...ctx, depth: ctx.depth + 1, vars: new Map(ctx.vars) });
}

const engine = { invoke, nested, checkWrite };

/** Literal values a later word of the same command line may refer to. */
function rememberValue(name, valueWord, ctx) {
  if (valueWord.dynamic || /[$`]/.test(valueWord.text)) {
    ctx.vars.delete(name);
    return;
  }
  const value = valueWord.text;
  ctx.vars.set(
    name,
    valueWord.tilde && (value === '~' || value.startsWith('~/'))
      ? ctx.env.home + value.slice(1)
      : value,
  );
}

const OUTPUT_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>']);

function checkCommand(cmd, ctx) {
  for (const a of cmd.assigns) {
    noteAssignment(a.name, ctx);
    rememberValue(a.name, a.value, ctx);
  }
  for (const r of cmd.redirs) {
    if (
      r.target &&
      (OUTPUT_REDIRECTS.has(r.op) || (r.op === '>&' && !/^[0-9-]+$/.test(r.target.text)))
    )
      checkWrite(r.target, ctx);
  }
  const args = argumentsOf(cmd.words, ctx);
  if (args.length === 0) return;
  const heredoc = cmd.redirs.find((r) => (r.op === '<<' || r.op === '<<-') && r.body !== null);
  const hereString = cmd.redirs.find((r) => r.op === '<<<' && r.target);
  const stdinScript = heredoc?.body ?? hereString?.target.text ?? null;
  invoke(
    args,
    cmd.assigns.map((a) => a.name),
    { cmd, stdinScript },
    ctx,
  );
}

/** cd, pushd, popd move the directory for what follows, so they change the shared context. */
function moveDirectory(cmd, ctx) {
  const target = cmd.words.find((w, k) => k > 0 && !w.text.startsWith('-'));
  if (cmd.words[0].text !== 'cd') ctx.cwd = null;
  else ctx.cwd = target ? (pathOf(target, ctx).paths?.[0] ?? null) : ctx.env.home;
}

/** export, declare, typeset, local, readonly: assignments, and a nameref names its target. */
function builtinDeclare(cmd, ctx) {
  for (const a of cmd.assigns) noteAssignment(a.name, ctx);
  const nameref = cmd.words.some((w) => /^-[a-zA-Z]*n/.test(w.text));
  for (const w of cmd.words.slice(1)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(w.text);
    if (w.text.startsWith('-') || !m) continue;
    const value = w.text.includes('=') ? w.text.slice(w.text.indexOf('=') + 1) : '';
    noteAssignment(m[1], ctx, nameref ? value : '');
    if (w.text.includes('='))
      rememberValue(m[1], { ...w, text: value, tilde: value.startsWith('~') }, ctx);
  }
  for (const r of cmd.redirs) if (OUTPUT_REDIRECTS.has(r.op)) checkWrite(r.target, ctx);
  return true;
}

const READ_VALUED = new Set(['-d', '-n', '-N', '-p', '-t', '-u', '-i', '-C', '-c', '-O', '-s']);

/** read, mapfile, readarray, getopts set the variables they name. */
function builtinRead(cmd, ctx) {
  for (let k = 1; k < cmd.words.length; k++) {
    const t = cmd.words[k].text;
    if (READ_VALUED.has(t)) k++;
    else if (t === '-a' && cmd.words[k + 1]) noteAssignment(cmd.words[++k].text, ctx);
    else if (!t.startsWith('-')) noteAssignment(t, ctx);
  }
  return false;
}

function builtinPrintf(cmd, ctx) {
  const at = cmd.words.findIndex((w) => w.text === '-v');
  if (at > 0 && cmd.words[at + 1]) noteAssignment(cmd.words[at + 1].text.replace(/\[.*$/, ''), ctx);
  return false;
}

const DIRECTORY_BUILTINS = new Set(['cd', 'pushd', 'popd']);

/** Builtins that set variables; returning true means there is nothing else to check. */
const BUILTINS = new Map([
  ...['export', 'declare', 'typeset', 'local', 'readonly'].map((name) => [name, builtinDeclare]),
  ...['read', 'mapfile', 'readarray', 'getopts'].map((name) => [name, builtinRead]),
  ['printf', builtinPrintf],
]);

function analyzeScript(text, ctx) {
  const { tokens } = tokenize(text, 0, null, ctx.depth);
  for (const cmd of structure(tokens, ctx.loopIds, ctx.state, ctx.underTimeout)) {
    const first = cmd.words[0];
    const name = first && !first.dynamic ? first.text : null;
    if (DIRECTORY_BUILTINS.has(name)) {
      moveDirectory(cmd, ctx);
      continue;
    }
    const builtin = BUILTINS.get(name);
    const local = { ...ctx, loopIds: cmd.loops };
    if (builtin?.(cmd, local)) continue;
    checkCommand(cmd, local);
  }
}

/** What only the whole line shows. */
function judgeWhole(ctx, processEnv) {
  const { info, state, tool } = ctx;
  if (tool !== 'Monitor') {
    for (const loop of state.loops) {
      if (loop.pgrepF) refuse(M.pgrepLoop);
      if ((loop.sleep || loop.pgrep) && !loop.underTimeout) refuse(M.waitLoop);
    }
  }
  // A process found by pattern in a pipe, and something killed by a computed PID.
  if (info.kills && info.finders.some((cmd) => cmd?.pipeTo)) refuse(M.kill);
  const assigned = [...info.assigned];
  if (info.deployCall && (info.envCleared || assigned.some((n) => DEPLOY_SENSITIVE.test(n))))
    refuse(M.deployEnv);
  // The session's own environment (a settings file's `env`, the shell it was started from).
  if (info.deployCall && Object.keys(processEnv).some((n) => n.startsWith('EXOCORTEX_REVIEW_')))
    refuse(M.reviewEnv);
  if (info.gitWrites && (info.envCleared || assigned.some((n) => GIT_SENSITIVE.test(n))))
    refuse(M.gitEnv);
}

/**
 * @typedef {{ home: string, repo: string }} GuardEnvironment
 * @typedef {{ tool?: string, cwd?: string | null, env: GuardEnvironment, processEnv?: Record<string, string | undefined>, subagent?: boolean }} ShellOptions
 */

/**
 * Decides one shell command. Returns the reason for a refusal, or null.
 * `tool` is `Bash`, `Monitor` (its command ends with the monitor, so it may
 * wait) or `PowerShell`.
 *
 * @param {string} command
 * @param {ShellOptions} options
 * @returns {string | null}
 */
export function checkShellCommand(
  command,
  { tool = 'Bash', cwd = null, env, processEnv = process.env, subagent = false } = {},
) {
  const info = {
    assigned: new Set(),
    deployCall: false,
    gitWrites: false,
    envCleared: false,
    finders: [],
    kills: false,
  };
  const ctx = {
    env,
    cwd,
    tool,
    info,
    engine,
    state: { loops: [] },
    vars: new Map(),
    depth: 0,
    loopIds: [],
    underTimeout: false,
    fromXargs: false,
    subagent,
  };
  try {
    analyzeScript(command, ctx);
    judgeWhole(ctx, processEnv);
    return null;
  } catch (error) {
    return reasonOf(error);
  }
}

/**
 * Decides a write by Write, Edit, MultiEdit or NotebookEdit.
 *
 * @param {unknown} path
 * @param {{ cwd?: string | null, env: GuardEnvironment }} options
 * @returns {string | null}
 */
export function checkFileWrite(path, { cwd = null, env } = {}) {
  if (typeof path !== 'string' || path === '') return null;
  try {
    checkWrite({ ...newWord(), text: path }, { env, cwd, vars: new Map() });
    return null;
  } catch (error) {
    return reasonOf(error);
  }
}
