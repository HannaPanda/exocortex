/**
 * The commands that run another command: `env`, `timeout`, `nohup`, `xargs`,
 * the shells with `-c`, `eval`, the interpreters with inline code, a nested
 * `claude`. Each hands what it runs back to the rules, with what it changes
 * on the way (a time limit, assignments, arguments from stdin).
 */

import { readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename } from 'node:path';

import { M, Refusal, refuse } from './messages.mjs';
import { markerIn, pathOf } from './paths.mjs';
import { checkPrivileged } from './rules-privilege.mjs';
import { ASSIGNMENT } from './structure.mjs';
import {
  commandName,
  DEPLOY_ENTRY,
  isRecursiveRm,
  PATTERN_KILLERS,
  splitOptions,
} from './words.mjs';

export function noteAssignment(name, ctx, valueText = '') {
  if (name.startsWith('EXOCORTEX_REVIEW_') || valueText.startsWith('EXOCORTEX_REVIEW_'))
    refuse(M.reviewEnv);
  ctx.info.assigned.add(name);
}

const run = (operands, prefix, meta, ctx) =>
  operands.length ? ctx.engine.invoke(operands, prefix, meta, ctx) : undefined;

/** A wrapper whose options (some taking a value) come before the command it runs. */
function optionsThen(valued = [], skipOperands = 0) {
  return (rest, prefix, meta, ctx) =>
    run(splitOptions(rest, new Set(valued), true).operands.slice(skipOperands), prefix, meta, ctx);
}

function wrapCommand(rest, prefix, meta, ctx) {
  const { options, operands } = splitOptions(rest, new Set(), true);
  // `command -v x` only looks a name up.
  if (options.some((o) => /^-[a-zA-Z]*[vV]/.test(o.name))) return;
  return run(operands, prefix, meta, ctx);
}

function wrapTimeout(rest, prefix, meta, ctx) {
  const { operands } = splitOptions(rest, new Set(['-s', '--signal', '-k', '--kill-after']), true);
  return run(operands.slice(1), prefix, meta, { ...ctx, underTimeout: true });
}

function wrapFlock(rest, prefix, meta, ctx) {
  const at = rest.findIndex((a) => a.text === '-c' || a.text === '--command');
  if (at >= 0) return rest[at + 2] ? ctx.engine.nested(rest[at + 2].text, ctx) : undefined;
  const { operands } = splitOptions(
    rest,
    new Set(['-w', '--timeout', '-E', '--conflict-exit-code']),
    true,
  );
  return run(operands.slice(1), prefix, meta, ctx);
}

/** One option of `env`: returns how many words it took, or 0 when the assignments begin. */
function envOption(rest, i, ctx) {
  const t = rest[i].text;
  if (
    ['-i', '--ignore-environment', '-'].includes(t) ||
    t.startsWith('--unset=') ||
    /^-u./.test(t)
  ) {
    ctx.info.envCleared = true;
    return 1;
  }
  if (t === '-u' || t === '--unset') {
    ctx.info.envCleared = true;
    return 2;
  }
  if (t === '-C' || t === '--chdir') return 2;
  if (t === '--' || (t.startsWith('-') && !t.includes('='))) return 1;
  return 0;
}

function wrapEnv(rest, prefix, meta, ctx) {
  const assigned = [];
  let i = 0;
  while (i < rest.length) {
    const t = rest[i].text;
    const split = /^(-S|--split-string)(=?)(.*)$/s.exec(t);
    if (split) {
      const first = split[3] || (split[2] ? '' : (rest[++i]?.text ?? ''));
      return ctx.engine.nested([first, ...rest.slice(i + 1).map((a) => a.text)].join(' '), ctx);
    }
    const took = envOption(rest, i, ctx);
    if (took) {
      i += took;
      continue;
    }
    const m = ASSIGNMENT.exec(t);
    if (!m) break;
    noteAssignment(m[1], ctx);
    assigned.push(m[1]);
    i++;
  }
  return run(rest.slice(i), [...prefix, ...assigned], meta, ctx);
}

const XARGS_VALUED = new Set([
  '-I',
  '-i',
  '-L',
  '-l',
  '-n',
  '-P',
  '-d',
  '-E',
  '-e',
  '-s',
  '-a',
  '--arg-file',
  '--delimiter',
  '--max-args',
  '--max-procs',
  '--max-lines',
  '--replace',
  '--eof',
  '--max-chars',
]);

function wrapXargs(rest, prefix, meta, ctx) {
  const { operands } = splitOptions(rest, XARGS_VALUED, true);
  if (operands.length === 0) return;
  const inner = commandName(operands[0]);
  if (inner === 'kill' || PATTERN_KILLERS.has(inner)) refuse(M.kill);
  if (inner === 'rm' && isRecursiveRm(operands.slice(1))) refuse(M.rmVariable);
  return run(operands, prefix, meta, { ...ctx, fromXargs: true });
}

function wrapWatch(rest, _prefix, _meta, ctx) {
  if (!ctx.underTimeout && ctx.tool !== 'Monitor') refuse(M.unbounded);
  const { operands } = splitOptions(rest, new Set(['-n', '--interval', '-d', '-q']), true);
  if (operands.length) ctx.engine.nested(operands.map((a) => a.text).join(' '), ctx);
}

const SYSTEMD_RUN_VALUED = new Set([
  '-p',
  '--property',
  '-u',
  '--unit',
  '-M',
  '--machine',
  '--description',
  '--slice',
  '--uid',
  '--gid',
  '-E',
  '--setenv',
  '--working-directory',
  '--on-calendar',
  '--on-active',
  '--on-boot',
  '--on-startup',
  '--on-unit-active',
  '--on-unit-inactive',
  '--timer-property',
  '--path-property',
  '--socket-property',
  '-H',
  '--host',
  '--nice',
  '--service-type',
]);

/** `systemd-run --user` runs as the same user; the system manager or another user is root's business. */
function wrapSystemdRun(rest, prefix, meta, ctx) {
  const { options, operands } = splitOptions(rest, SYSTEMD_RUN_VALUED, true);
  const value = (o) => o.value?.text ?? o.name.split('=').slice(1).join('=');
  const elevating = options.some(
    (o) =>
      o.name.startsWith('--uid') ||
      o.name.startsWith('--gid') ||
      (/^(-p|--property)/.test(o.name) && /^(User|Group|DynamicUser)=/i.test(value(o))),
  );
  if (!options.some((o) => o.name === '--user') || elevating) checkPrivileged(rest, meta, ctx);
  for (const o of options) {
    const m = /^(-E|--setenv)/.test(o.name) ? ASSIGNMENT.exec(value(o)) : null;
    if (m) noteAssignment(m[1], ctx);
  }
  return run(operands, prefix, meta, ctx);
}

function wrapMachinectl(rest, _prefix, meta, ctx) {
  const sub = rest.find((a) => !a.text.startsWith('-'))?.text;
  if (sub === 'shell' || sub === 'login') checkPrivileged(rest, meta, ctx);
}

/** A nested session's settings (`--settings`, inline or a file) can hand its shell any variable. */
function wrapClaude(rest, _prefix, _meta, ctx) {
  rest.forEach((a, k) => {
    if (a.text.includes('EXOCORTEX_REVIEW_')) refuse(M.reviewEnv);
    const file =
      a.text === '--settings'
        ? rest[k + 1]
        : a.text.startsWith('--settings=')
          ? { ...a, text: a.text.slice(11) }
          : null;
    if (!file || file.text.trimStart().startsWith('{')) return;
    const p = pathOf(file, ctx);
    try {
      if (p.paths && readFileSync(p.paths.at(-1), 'utf8').includes('EXOCORTEX_REVIEW_'))
        refuse(M.reviewEnv);
    } catch (error) {
      if (error instanceof Refusal) throw error;
    }
  });
}

function wrapEval(rest, _prefix, _meta, ctx) {
  noteDeployCall(rest, ctx);
  ctx.engine.nested(rest.map((a) => a.text).join(' '), ctx);
}

function wrapSource(rest, _prefix, _meta, ctx) {
  const p = rest[0] ? pathOf(rest[0], ctx) : { unknown: '' };
  if (!p.paths) return;
  try {
    const file = p.paths.at(-1);
    if (!statSync(file).isFile() || statSync(file).size > 1_000_000) return;
    if (
      /(^|[\s;&|(])(export\s+|declare\s+-x\s+)?(EXOCORTEX_REVIEW_\w*|GIT_CONFIG\w*)=/m.test(
        readFileSync(file, 'utf8'),
      )
    )
      refuse(M.sourceEnv);
  } catch (error) {
    if (error instanceof Refusal) throw error;
  }
}

const SSH_VALUED = new Set([
  '-b',
  '-c',
  '-D',
  '-E',
  '-e',
  '-F',
  '-I',
  '-i',
  '-J',
  '-L',
  '-l',
  '-m',
  '-O',
  '-o',
  '-p',
  '-Q',
  '-R',
  '-S',
  '-W',
  '-w',
]);

/** A command over ssh to this very host is a command here. */
function wrapSsh(rest, _prefix, _meta, ctx) {
  const { operands } = splitOptions(rest, SSH_VALUED, true);
  const host = operands[0]?.text.replace(/^.*@/, '');
  if (
    host &&
    ['localhost', '127.0.0.1', '::1', 'main', hostname()].includes(host) &&
    operands.length > 1
  ) {
    ctx.engine.nested(
      operands
        .slice(1)
        .map((a) => a.text)
        .join(' '),
      ctx,
    );
  }
}

export function noteDeployCall(args, ctx) {
  if (args.some((a) => DEPLOY_ENTRY.has(basename(a.text)))) ctx.info.deployCall = true;
}

export const WRAPPERS = new Map([
  ['command', wrapCommand],
  ['builtin', wrapCommand],
  ['exec', optionsThen(['-a'])],
  ...['nohup', 'chronic', 'unbuffer', 'caffeinate', 'catchsegv', 'busybox'].map((name) => [
    name,
    run,
  ]),
  ['time', optionsThen(['-f', '-o', '--format', '--output'])],
  ['nice', optionsThen(['-n', '--adjustment'])],
  ['ionice', optionsThen(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata'])],
  ['stdbuf', optionsThen(['-i', '-o', '-e'])],
  ['setsid', optionsThen()],
  ['taskset', optionsThen([], 1)],
  ['chrt', optionsThen([], 1)],
  ['strace', optionsThen(['-o', '-e', '-p', '-s', '-u', '-E', '-P', '-I', '-b', '-a', '-X'])],
  ['ltrace', optionsThen(['-o', '-e', '-p', '-s', '-u', '-a'])],
  ['systemd-inhibit', optionsThen(['--what', '--who', '--why', '--mode'])],
  ['cgexec', optionsThen(['-g'])],
  ['flock', wrapFlock],
  ['timeout', wrapTimeout],
  ['gtimeout', wrapTimeout],
  ['env', wrapEnv],
  ['xargs', wrapXargs],
  ['watch', wrapWatch],
  ['systemd-run', wrapSystemdRun],
  ['machinectl', wrapMachinectl],
  ['claude', wrapClaude],
  ['eval', wrapEval],
  ['source', wrapSource],
  ['.', wrapSource],
  ['ssh', wrapSsh],
]);

/**
 * What a command reads on stdin when the command before it in a pipe is
 * `echo` or `printf` with literal words (`echo 'pkill -f x' | bash`).
 */
function pipedText(meta) {
  const source = meta.cmd?.pipeSource;
  const first = source?.words[0]?.text;
  if (first !== 'echo' && first !== 'printf') return null;
  return source.words
    .slice(1)
    .filter((w) => !/^-[neE]+$/.test(w.text))
    .map((w) => w.text)
    .join(' ');
}

const stdinOf = (meta) => meta.stdinScript ?? pipedText(meta);

/** `bash -c '…'` runs the string; `bash script` runs a file; `bash` alone reads stdin. */
export function shellInvocation(rest, meta, ctx) {
  let i = 0;
  let wantsCommand = false;
  for (; i < rest.length; i++) {
    const t = rest[i].text;
    if (t === '--' || t === '-') {
      i++;
      break;
    }
    if (/^[-+]o$/.test(t) || t === '--rcfile' || t === '--init-file') i++;
    else if (/^-[a-zA-Z]+$/.test(t)) wantsCommand ||= t.includes('c');
    else if (!/^\+[a-zA-Z]+$/.test(t) && !t.startsWith('--')) break;
  }
  const operand = rest[i];
  if (wantsCommand) {
    if (operand) {
      noteDeployCall([operand], ctx);
      ctx.engine.nested(operand.text, ctx);
    }
    return;
  }
  const stdin = stdinOf(meta);
  if (operand) noteDeployCall([operand], ctx);
  else if (stdin !== null) ctx.engine.nested(stdin, ctx);
}

/** Code that writes or runs something: a path in it may be a target. */
const WRITING_CODE =
  /\b(write\w*|appendFile\w*|createWriteStream|unlink\w*|rmSync|rmdir\w*|rmtree|remove|rename\w*|os\.replace|chmod\w*|chown\w*|symlink\w*|link(Sync)?|copy\w*|move|truncate\w*|system|popen|subprocess|spawn\w*|exec\w*|Popen|mkdir\w*|touch|Path\s*\(|open\s*\([^)]*['"][wax+])/;
const CODE_ENV_REVIEW = [
  /['"]EXOCORTEX_REVIEW_\w*['"]\s*[:\],)]/,
  /\.EXOCORTEX_REVIEW_\w*\s*=(?!=)/,
  /[{,]\s*EXOCORTEX_REVIEW_\w*\s*:/,
  /['"]EXOCORTEX_REVIEW_\w*=/,
];
const CODE_HOOKS = [
  /['"]core\.hookspath['"]/i,
  /['"]git\b[^'"\n]*(hookspath|--no-verify)/i,
  /['"]--no-verify['"]/,
];
const CODE_KILLS = /['"](pkill|killall)(\s|['"])/;
const CODE_ROOT = /['"](sudo|doas|pkexec|runuser|su)(\s|['"])/;

/**
 * Inline code is not read as a program. What is looked for is what it would
 * take to do the forbidden things from it: a protected path as a literal in
 * code that writes or runs something, a review variable set as a key or by
 * assignment, the git hook switches as arguments, a forbidden command at the
 * start of a string. Code that only mentions these words in prose passes.
 */
export function checkInlineCode(code, ctx) {
  const literals = [...code.matchAll(/(['"])((?:(?!\1)[^\s\\])+)\1/g)].map((m) => m[2]);
  const pathLiteral = literals.some(
    (l) => markerIn(l) || l.includes(`${ctx.env.home}/.local/state`),
  );
  if (pathLiteral && WRITING_CODE.test(code)) refuse(M.inlineCode);
  if ([...CODE_ENV_REVIEW, ...CODE_HOOKS, CODE_KILLS].some((re) => re.test(code)))
    refuse(M.inlineCode);
  // Root from inline code: a subagent gets none, the main session none that names the gate.
  if (CODE_ROOT.test(code) && ctx.subagent) refuse(M.sudoSubagent);
  if (
    CODE_ROOT.test(code) &&
    /\/etc\/claude-code|exocortex-claude-guard|\.local\/state\/exocortex|\.last-deployed-sha|deploy\.sh|scripts\/review/.test(
      code,
    )
  )
    refuse(M.sudoGate);
}

const CODE_FLAGS = new Set(['-c', '-e', '-E', '-p', '--eval', '--print', '-r']);

/** The inline code of an interpreter call, and the files it names. */
function interpreterParts(name, rest) {
  let code = null;
  const files = [];
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i].text;
    const inline = /^--(eval|print)=(.*)$/s.exec(t);
    if ((CODE_FLAGS.has(t) || (name === 'perl' && /^-[a-zA-Z]*e$/.test(t))) && rest[i + 1])
      code = (code ?? '') + rest[++i].text;
    else if (inline) code = (code ?? '') + inline[2];
    else if (!t.startsWith('-')) files.push(rest[i]);
  }
  return { code, files, inPlace: name === 'perl' && rest.some((a) => /^-[a-zA-Z]*i/.test(a.text)) };
}

export function interpreterInvocation(name, rest, meta, ctx) {
  const { code, files, inPlace } = interpreterParts(name, rest);
  noteDeployCall(files, ctx);
  const fromStdin =
    code === null && (rest.length === 0 || rest[0].text === '-') ? stdinOf(meta) : null;
  if (code !== null || fromStdin !== null) checkInlineCode(code ?? fromStdin, ctx);
  if (inPlace) for (const f of files) ctx.engine.checkWrite(f, ctx);
}
