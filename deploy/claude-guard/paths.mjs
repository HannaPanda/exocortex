/**
 * Which paths the guard protects, and how a word on a command line becomes a
 * path: `~` and `$HOME` expanded, relative to the directory the command runs
 * in, symbolic links resolved as far as the path exists. A path that depends
 * on something the guard cannot know is judged by its text.
 */

import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

import { M, refuse } from './messages.mjs';
import { newWord } from './tokenizer.mjs';

/** The protected places of this host: exact files, and directories with everything in them. */
export function protections(env) {
  const { home, repo } = env;
  const exact = [
    join(repo, '.last-deployed-sha'),
    ...[
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.local/bin/claude',
      '.local/bin/hermes',
    ].map((p) => join(home, p)),
    ...[
      '.bashrc',
      '.bash_profile',
      '.bash_login',
      '.profile',
      '.zshrc',
      '.zshenv',
      '.zprofile',
      '.gitconfig',
      '.pam_environment',
    ].map((p) => join(home, p)),
  ];
  const trees = [
    join(home, '.local/state/exocortex'),
    '/etc/claude-code',
    '/usr/local/lib/exocortex-claude-guard',
    '/usr/local/lib/exocortex-git-hooks',
    ...[
      '.claude/session-env',
      '.claude/shell-snapshots',
      '.config/git',
      '.config/environment.d',
      '.local/share/claude',
    ].map((p) => join(home, p)),
  ];
  return { exact, trees };
}

/** Protected wherever they are. */
const PROTECTED_ANYWHERE = [
  /(^|\/)\.claude\/settings(\.local)?\.json$/,
  /(^|\/)\.git\/hooks(\/|$)/,
  /(^|\/)\.git\/config$/,
];

/** Text that names a protected place, for paths the guard cannot resolve. */
const PROTECTED_MARKERS = [
  /\.last-deployed-sha/,
  /\.local\/state\/exocortex/,
  /\/etc\/claude-code/,
  /managed-settings/,
  /exocortex-claude-guard/,
  /exocortex-git-hooks/,
  /\.claude\/(settings|session-env|shell-snapshots)/,
  /(^|[/~'"\s=])\.(bashrc|bash_profile|bash_login|profile|zshrc|zshenv|zprofile|gitconfig|pam_environment)\b/,
  /\.git\/(hooks|config)\b/,
  /\.config\/(git|environment\.d)\//,
  /\.local\/bin\/(claude|hermes)\b/,
  /\.local\/share\/claude/,
];

export function markerIn(text) {
  return PROTECTED_MARKERS.some((m) => m.test(text));
}

const SYSTEM_DIRS = [
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/home',
  '/lib',
  '/lib64',
  '/opt',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/srv',
  '/sys',
  '/tmp',
  '/usr',
  '/var',
  '/var/lib',
  '/var/log',
  '/var/www',
  '/snap',
];

/** Directories a recursive deletion must never reach, nor any directory above them. */
function criticalDirs(env) {
  return [
    ...SYSTEM_DIRS,
    env.home,
    env.repo,
    ...['.claude', '.local', '.config', '.claude/jobs'].map((p) => join(env.home, p)),
  ];
}

/** The path with symbolic links resolved as far as it exists. */
export function realpathish(path) {
  let head = path;
  const tail = [];
  for (let i = 0; i < 64; i++) {
    try {
      return join(realpathSync(head), ...tail.toReversed());
    } catch {
      if (head === '/' || head === '.') return path;
      tail.push(basename(head));
      head = dirname(head);
    }
  }
  return path;
}

export const within = (path, dir) => path === dir || path.startsWith(dir === '/' ? '/' : `${dir}/`);

function expandHome(word, text, ctx) {
  if (word.tilde && (text === '~' || text.startsWith('~/'))) return ctx.env.home + text.slice(1);
  if (word.tilde && /^~[a-z_][a-z0-9_-]*(\/|$)/.test(text)) return `/home/${text.slice(1)}`;
  return text
    .replace(/^\$\{?HOME\}?(?=\/|$)/, ctx.env.home)
    .replace(/^\$\{?PWD\}?(?=\/|$)/, ctx.cwd ?? '$PWD');
}

/**
 * A word as a path: `{ paths: [absolute candidates], glob }`, or
 * `{ unknown: text }` when it depends on something the guard cannot know.
 */
export function pathOf(word, ctx) {
  let text = expandHome(word, word.text, ctx);
  const varRef = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?(?=\/|$)/.exec(text);
  if (varRef && ctx.vars?.has(varRef[1]))
    text = ctx.vars.get(varRef[1]) + text.slice(varRef[0].length);
  if (/[$`]/.test(text) || text.includes('$(…)')) return { unknown: text };
  if (!isAbsolute(text)) {
    if (!ctx.cwd) return { unknown: text };
    text = join(ctx.cwd, text);
  }
  const normal = normalize(text).replace(/(.)\/+$/, '$1');
  const real = realpathish(normal);
  return {
    paths: real === normal ? [normal] : [normal, real],
    glob: word.glob && !word.quoted ? normal : null,
  };
}

export function globRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    const close = ch === '[' ? pattern.indexOf(']', i + 2) : -1;
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else if (close > 0) {
      re += `[${pattern
        .slice(i + 1, close)
        .replace(/^!/, '^')
        .replaceAll('\\', '\\\\')}]`;
      i = close;
    } else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function ancestors(path) {
  const out = [];
  let p = path;
  while (p !== '/') {
    p = dirname(p);
    out.push(p);
  }
  return out;
}

/** Whether writing (or, when `destructive`, removing) `path` touches a protected place. */
export function touchesProtected(path, env, destructive) {
  const { exact, trees } = protections(env);
  if (exact.includes(path) || trees.some((t) => within(path, t))) return true;
  if (PROTECTED_ANYWHERE.some((re) => re.test(path))) return true;
  return destructive && [...exact, ...trees].some((p) => within(p, path));
}

function globTouchesProtected(pattern, env, destructive) {
  const re = globRegex(pattern);
  const literal = pattern.slice(0, pattern.search(/[*?[]/));
  const literalDir = literal.replace(/\/[^/]*$/, '') || '/';
  const { exact, trees } = protections(env);
  for (const p of [...exact, ...trees]) {
    const candidates = destructive ? [p, ...ancestors(p)] : [p];
    if (candidates.some((c) => re.test(c))) return true;
    if (trees.includes(p) && within(literalDir, p)) return true;
  }
  return PROTECTED_ANYWHERE.some((r) => r.test(literal));
}

/** Refuses when `word` names a protected place; `destructive` also counts the directories above one. */
export function checkWrite(word, ctx, destructive = false) {
  if (!word) return;
  const p = pathOf(word, ctx);
  if (p.unknown !== undefined) {
    if (markerIn(p.unknown)) refuse(M.protectedWrite(p.unknown));
    return;
  }
  if (p.glob) {
    if (globTouchesProtected(p.glob, ctx.env, destructive)) refuse(M.protectedWrite(p.glob));
    return;
  }
  for (const path of p.paths)
    if (touchesProtected(path, ctx.env, destructive)) refuse(M.protectedWrite(path));
}

/** A path given as plain text (a value after `=`, a file tool's argument). */
export function textWord(text, from = newWord()) {
  return { ...from, text, tilde: text.startsWith('~'), dynamic: /[$`]/.test(text) };
}

/**
 * A glob is refused when it stands for a whole directory level right under a
 * critical one (`/var/www/*`, `~/*`, `*` in the repository), or when it can
 * match a critical directory itself (`/var/www/exo*`).
 */
function checkRecursiveGlob(glob, ctx) {
  const critical = criticalDirs(ctx.env);
  const literal = glob.slice(0, glob.search(/[*?[]/));
  const parent = literal.endsWith('/') ? literal.replace(/\/+$/, '') || '/' : dirname(literal);
  const segmentPrefix = literal.slice(literal.lastIndexOf('/') + 1);
  const re = globRegex(glob);
  if (
    (segmentPrefix === '' && critical.some((c) => within(c, parent))) ||
    critical.some((c) => re.test(c))
  )
    refuse(M.rmCritical(glob));
  if (globTouchesProtected(glob, ctx.env, true)) refuse(M.protectedWrite(glob));
}

/** Refuses a recursive deletion of a critical directory, of a glob at the top, or through a variable. */
export function checkRecursiveDelete(word, ctx) {
  if (word.dynamic || /[$`]/.test(word.text)) refuse(M.rmVariable);
  if (word.text === '--no-preserve-root') refuse(M.rmCritical('/'));
  const p = pathOf(word, ctx);
  if (p.unknown !== undefined) {
    if (/^(\.\.?|\*|\.\/\*|\.\*)$/.test(p.unknown) || /^\.\.?(\/|$)/.test(p.unknown))
      refuse(M.rmCritical(`${p.unknown} (Arbeitsverzeichnis unbekannt)`));
    if (markerIn(p.unknown)) refuse(M.protectedWrite(p.unknown));
    return;
  }
  if (p.glob) return checkRecursiveGlob(p.glob, ctx);
  const critical = criticalDirs(ctx.env);
  for (const path of p.paths) {
    if (critical.some((c) => within(c, path))) refuse(M.rmCritical(path));
    if (touchesProtected(path, ctx.env, true)) refuse(M.protectedWrite(path));
  }
}
