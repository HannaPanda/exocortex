/**
 * Root (issue #422). `johanna` may run anything with sudo, and Johanna wants
 * the main session to do server work with it (packages, services, system
 * files), unattended too. So the main session may use sudo and its
 * relatives, except for a command that names the deploy gate or this guard:
 * their paths, `scripts/deploy.sh`, the review gate, the review variables.
 * The privileged command also passes every other rule, so `sudo pkill -f` is
 * still a pattern kill. A subagent gets no root at all; it hands root work
 * back to the main session.
 *
 * A container with host rights is root by another door, so Docker and
 * Podman get a check of their own: the main session may start one, a
 * subagent may not, and no session may start a container whose command line
 * names the gate. What is checked is the words of the `run`, `create` or
 * `compose run` call and the sources of its mounts; what the container then
 * runs inside is not read, unlike the script a sudo command takes on stdin.
 * A mount names the gate when its source is a gate path; a writable mount
 * also when its source lies above one (`/`, `/etc`, `/usr`, the home
 * directory, the repository) or touches another protected path, because the
 * container could then write it. A read-only mount above a gate path stays
 * allowed, as `sudo ls /etc` does: reading the repository into a container
 * is ordinary work.
 *
 * This catches mistakes and drift, it is no boundary: a root command that
 * does not name the gate can still change it.
 */

import { M, refuse } from './messages.mjs';
import { checkWrite, markerIn, pathOf, touchesProtected, within } from './paths.mjs';
import { newWord } from './tokenizer.mjs';

/** Text naming the gate or the guard. */
const GATE_TEXT = [
  /\/etc\/claude-code/,
  /managed-settings/,
  /exocortex-claude-guard/,
  /exocortex-git-hooks/,
  /\.local\/state\/exocortex/,
  /\.last-deployed-sha/,
  /(^|[/\s'"=;&|(])(deploy\.sh|review\.mjs|reviewer\.mjs)\b/,
  /scripts\/review/,
  /EXOCORTEX_REVIEW_/,
];

/** The gate's places on disk, for words that name them by a relative path. */
function gatePaths(env) {
  return {
    trees: [
      '/etc/claude-code',
      '/usr/local/lib/exocortex-claude-guard',
      '/usr/local/lib/exocortex-git-hooks',
      `${env.home}/.local/state/exocortex`,
      `${env.repo}/scripts/review`,
    ],
    exact: [
      `${env.repo}/.last-deployed-sha`,
      `${env.repo}/scripts/deploy.sh`,
      `${env.repo}/scripts/review.mjs`,
    ],
  };
}

function wordNamesGate(word, ctx) {
  const text = word.text.replace(/^~(?=\/|$)/, ctx.env.home).replace(/\$\{?HOME\}?/g, ctx.env.home);
  if (GATE_TEXT.some((re) => re.test(text))) return true;
  const { trees, exact } = gatePaths(ctx.env);
  const p = pathOf(word, ctx);
  return (p.paths ?? []).some((path) => exact.includes(path) || trees.some((t) => within(path, t)));
}

/**
 * The common part of every privileged command: refused in a subagent, and
 * refused when any of its words, or the script it reads on stdin, names the
 * gate.
 */
export function checkPrivileged(args, meta, ctx) {
  if (ctx.subagent) refuse(M.sudoSubagent);
  if (args.some((a) => wordNamesGate(a, ctx))) refuse(M.sudoGate);
  if (meta.stdinScript && GATE_TEXT.some((re) => re.test(meta.stdinScript))) refuse(M.sudoGate);
}

/** What the privileged command runs: the rest as a command, or a script on stdin. */
function runPrivileged(inner, meta, ctx) {
  if (inner.length) return ctx.engine.invoke(inner, [], meta, ctx);
  if (meta.stdinScript) ctx.engine.nested(meta.stdinScript, ctx);
}

const SUDO_VALUED = new Set([
  '-u',
  '-g',
  '-C',
  '-D',
  '-h',
  '-p',
  '-r',
  '-t',
  '-T',
  '-U',
  '--user',
  '--group',
  '--close-from',
  '--chdir',
  '--host',
  '--prompt',
  '--role',
  '--type',
  '--command-timeout',
  '--other-user',
]);

/** Words after the options of sudo, doas or pkexec, whose valued options are `valued`. */
function afterOptions(args, valued) {
  let i = 0;
  while (i < args.length && args[i].text.startsWith('-')) {
    if (args[i].text === '--') return args.slice(i + 1);
    i += valued.has(args[i].text) ? 2 : 1;
  }
  return args.slice(i);
}

function checkSudo(args, _prefix, meta, ctx) {
  checkPrivileged(args, meta, ctx);
  const editing = args.some((a) => a.text === '-e' || a.text === '--edit');
  const inner = afterOptions(args, SUDO_VALUED);
  if (editing) for (const f of inner) checkWrite(f, ctx);
  else runPrivileged(inner, meta, ctx);
}

function checkSudoedit(args, _prefix, meta, ctx) {
  checkPrivileged(args, meta, ctx);
  for (const f of afterOptions(args, SUDO_VALUED)) checkWrite(f, ctx);
}

/** doas and pkexec: options, then the command. */
function checkPrefixed(valued) {
  return (args, _prefix, meta, ctx) => {
    checkPrivileged(args, meta, ctx);
    runPrivileged(afterOptions(args, new Set(valued)), meta, ctx);
  };
}

/** su and `runuser -l user -c …`: the command is a string; `runuser -u user cmd` runs words. */
function checkSu(name) {
  return (args, _prefix, meta, ctx) => {
    checkPrivileged(args, meta, ctx);
    const at = args.findIndex((a) => a.text === '-c' || a.text === '--command');
    const inline = args.find((a) => a.text.startsWith('--command='));
    if (at >= 0 && args[at + 1]) return ctx.engine.nested(args[at + 1].text, ctx);
    if (inline) return ctx.engine.nested(inline.text.slice(10), ctx);
    if (name === 'runuser' && args.some((a) => a.text === '-u' || a.text === '--user')) {
      return runPrivileged(
        afterOptions(
          args,
          new Set(['-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell']),
        ),
        meta,
        ctx,
      );
    }
    if (meta.stdinScript) ctx.engine.nested(meta.stdinScript, ctx);
  };
}

/** Writable host paths a subagent's container may not mount: root by another door. */
const SENSITIVE_MOUNTS = [
  '/etc',
  '/usr',
  '/root',
  '/boot',
  '/run',
  '/var/run',
  '/proc',
  '/sys',
  '/dev',
  '/var/lib/docker',
];

/** A mount option's value counts as set unless it says false. */
const optionSet = (fields, key) => key in fields && !/^(false|0)$/i.test(fields[key] ?? '');

function mountSource(spec) {
  if (spec.includes('source=') || spec.includes('src=')) {
    const fields = Object.fromEntries(spec.split(',').map((f) => f.split('=')));
    return {
      source: fields.source ?? fields.src ?? '',
      readOnly: optionSet(fields, 'readonly') || optionSet(fields, 'ro'),
    };
  }
  const parts = spec.split(':');
  return { source: parts[0], readOnly: parts.length > 2 && parts[2].split(',').includes('ro') };
}

/** Whether a writable mount of `path` reaches a gate path: one of them, or a directory above one. */
function mountReachesGate(path, env) {
  const { trees, exact } = gatePaths(env);
  return [...trees, ...exact].some((g) => within(path, g) || within(g, path));
}

/**
 * A writable bind mount. Every session: refused when it reaches the gate or
 * another protected path. A subagent: also refused for a system path, the
 * home directory or the Docker socket.
 */
function checkMount(spec, ctx) {
  const { source, readOnly } = mountSource(spec);
  if (readOnly || !/^[/~$.]/.test(source)) return; // read-only, or a named volume
  const p = pathOf({ ...newWord(), text: source, tilde: source.startsWith('~') }, ctx);
  if (
    p.unknown !== undefined &&
    (markerIn(p.unknown) || GATE_TEXT.some((re) => re.test(p.unknown)))
  )
    refuse(M.dockerGate);
  for (const path of p.paths ?? []) {
    if (mountReachesGate(path, ctx.env) || touchesProtected(path, ctx.env, true))
      refuse(M.dockerGate);
    if (
      ctx.subagent &&
      (path === '/' || path === '/home' || SENSITIVE_MOUNTS.some((s) => within(path, s)))
    )
      refuse(M.dockerSubagent);
  }
}

/** The subcommand of a docker call, past global options and `container`/`compose`. */
function dockerSubcommand(args) {
  let i = 0;
  while (i < args.length && args[i].text.startsWith('-'))
    i += ['-H', '--host', '--context', '-c', '--config', '-l', '--log-level'].includes(args[i].text)
      ? 2
      : 1;
  const sub = args[i]?.text;
  const rest = args.slice(i + 1);
  if (sub !== 'container' && sub !== 'compose') return { sub, rest };
  const next = rest.findIndex((a) => !a.text.startsWith('-'));
  const inner = rest[next]?.text;
  if (sub === 'compose' && inner !== 'run') return { sub: 'compose', rest: [] };
  return { sub: inner, rest: rest.slice(next + 1) };
}

function mountSpec(t, next) {
  if (t === '-v' || t === '--volume' || t === '--mount') return next ?? '';
  if (t.startsWith('--volume=') || t.startsWith('--mount=')) return t.slice(t.indexOf('=') + 1);
  if (/^-v./.test(t)) return t.slice(2);
  return null;
}

/** Whether a `run`/`create` option gives the container rights on the host. */
function hostRights(t, next) {
  if (t === '--privileged' || t.startsWith('--cap-add') || t.startsWith('--device')) return true;
  const securityOpt =
    t === '--security-opt' ? (next ?? '') : t.startsWith('--security-opt=') ? t.slice(15) : null;
  if (securityOpt !== null && /unconfined|label[:=]disable/i.test(securityOpt)) return true;
  return (
    /^--(pid|userns|ipc|uts|cgroupns)(=host)?$/.test(t) && (t.endsWith('=host') || next === 'host')
  );
}

function checkRunOption(t, next, ctx) {
  if (ctx.subagent && hostRights(t, next)) refuse(M.dockerSubagent);
  const spec = mountSpec(t, next);
  if (spec !== null) checkMount(spec, ctx);
}

function checkDocker(args, _prefix, _meta, ctx) {
  const { sub, rest } = dockerSubcommand(args);
  if (sub === 'cp') {
    const ops = rest.filter((a) => !a.text.startsWith('-'));
    if (ops.length >= 2 && !ops.at(-1).text.includes(':')) checkWrite(ops.at(-1), ctx);
    return;
  }
  if (sub !== 'run' && sub !== 'create') return;
  if (rest.some((a) => wordNamesGate(a, ctx))) refuse(M.dockerGate);
  rest.forEach((a, k) => checkRunOption(a.text, rest[k + 1]?.text, ctx));
}

export const privilegeRules = new Map([
  ['sudo', checkSudo],
  ['sudo-rs', checkSudo],
  ['sudoedit', checkSudoedit],
  ['su', checkSu('su')],
  ['su-rs', checkSu('su')],
  ['runuser', checkSu('runuser')],
  ['doas', checkPrefixed(['-u', '-C'])],
  ['pkexec', checkPrefixed(['--user'])],
  ['docker', checkDocker],
  ['podman', checkDocker],
]);
