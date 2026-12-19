/**
 * Deleting and writing files: no recursive deletion of a variable or of a
 * top-level directory (issue #419), and no write to what the deploy gates
 * and this guard rest on (issue #422).
 */

import { basename, join } from 'node:path';

import { M, refuse } from './messages.mjs';
import {
  checkRecursiveDelete,
  checkWrite,
  globRegex,
  pathOf,
  protections,
  textWord,
  within,
} from './paths.mjs';
import { newWord } from './tokenizer.mjs';
import { commandName, isRecursiveRm, PATTERN_KILLERS, splitOptions } from './words.mjs';

function checkRemove(name) {
  return (args, _prefix, _meta, ctx) => {
    const recursive = name === 'rm' && isRecursiveRm(args);
    if (recursive && ctx.fromXargs) refuse(M.rmVariable);
    for (const o of splitOptions(args).operands) {
      if (recursive) checkRecursiveDelete(o, ctx);
      else checkWrite(o, ctx, false);
    }
  };
}

const FIND_FILTERS = new Set([
  '-name',
  '-iname',
  '-path',
  '-ipath',
  '-regex',
  '-iregex',
  '-newer',
  '-mtime',
  '-mmin',
  '-size',
  '-user',
  '-empty',
  '-inum',
  '-samefile',
]);

function findExec(expr, ctx) {
  const at = expr.findIndex((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a.text));
  if (at < 0) return;
  const endAt = expr.findIndex((a, k) => k > at && (a.text === ';' || a.text === '+'));
  const inner = expr.slice(at + 1, endAt < 0 ? undefined : endAt);
  if (inner.length === 0) return;
  const innerName = commandName(inner[0]);
  if (innerName === 'rm' && isRecursiveRm(inner.slice(1))) refuse(M.rmVariable);
  if (innerName === 'kill' || PATTERN_KILLERS.has(innerName)) refuse(M.kill);
  // The inner command through the rules, with `{}` standing for an unknown path.
  ctx.engine.invoke(
    inner.filter((a) => a.text !== '{}'),
    [],
    { cmd: null, stdinScript: null },
    ctx,
  );
}

function findDeleteRoot(root, names, filtered, ctx) {
  if (root.dynamic) refuse(M.rmVariable);
  if (!filtered) return checkRecursiveDelete(root, ctx);
  const p = pathOf(root, ctx);
  if (p.unknown !== undefined) return;
  const { exact, trees } = protections(ctx.env);
  for (const path of p.paths) {
    if (trees.some((t) => within(path, t) || within(t, path))) refuse(M.protectedWrite(path));
    const hit = exact.find(
      (e) =>
        within(e, path) &&
        (names.length === 0 || names.some((n) => globRegex(n).test(basename(e)))),
    );
    if (hit) refuse(M.protectedWrite(hit));
  }
}

function checkFind(args, _prefix, _meta, ctx) {
  const firstExpr = args.findIndex((a) => /^[-(!]/.test(a.text) && !/^-[HLP]$/.test(a.text));
  const roots = (firstExpr < 0 ? args : args.slice(0, firstExpr)).filter(
    (a) => !/^-[HLP]$/.test(a.text),
  );
  const expr = firstExpr < 0 ? [] : args.slice(firstExpr);
  findExec(expr, ctx);
  if (!expr.some((a) => a.text === '-delete')) return;
  const names = expr.flatMap((a, k) =>
    ['-name', '-iname'].includes(a.text) && expr[k + 1] ? [expr[k + 1].text] : [],
  );
  const filtered = expr.some((a) => FIND_FILTERS.has(a.text));
  for (const root of roots.length ? roots : [{ ...newWord(), text: '.' }])
    findDeleteRoot(root, names, filtered, ctx);
}

const WRITER_VALUES = new Map([
  ['truncate', ['-s', '--size', '-r', '--reference']],
  ['touch', ['-d', '-t', '-r', '--date', '--reference']],
  ['mkdir', ['-m', '--mode']],
  ['setfacl', ['-m', '-x', '-M', '-X', '--modify', '--remove', '--set']],
]);

/** Commands whose every operand is a file they write. */
function checkWriter(name) {
  return (args, _prefix, _meta, ctx) => {
    for (const o of splitOptions(args, new Set(WRITER_VALUES.get(name) ?? [])).operands)
      checkWrite(o, ctx);
  };
}

function checkMode(args, _prefix, _meta, ctx) {
  const { options, operands } = splitOptions(args, new Set(['--reference']));
  const targets = options.some((o) => o.name.startsWith('--reference'))
    ? operands
    : operands.slice(1);
  const recursive = args.some((a) => a.text === '-R' || a.text === '--recursive');
  for (const o of targets) checkWrite(o, ctx, recursive);
}

const COPY_VALUES = new Set([
  '-t',
  '--target-directory',
  '-S',
  '--suffix',
  '-m',
  '--mode',
  '-o',
  '--owner',
  '-g',
  '--group',
  '-e',
  '--rsh',
  '--exclude',
  '--include',
  '--filter',
  '-f',
  '--files-from',
  '--exclude-from',
  '--include-from',
  '--chmod',
  '--chown',
  '--backup-dir',
  '--log-file',
  '--password-file',
  '-P',
  '-i',
  '-l',
  '-F',
  '-J',
  '--rsync-path',
  '--partial-dir',
  '--temp-dir',
  '-T',
  '--compare-dest',
  '--copy-dest',
  '--link-dest',
]);

function copyDestination(name, options, operands) {
  const target = options.find((o) => o.name === '-t' || o.name === '--target-directory');
  if (target?.value) return target.value;
  const inline = options.find((o) => o.name.startsWith('--target-directory='));
  if (inline) return textWord(inline.name.slice(inline.name.indexOf('=') + 1));
  if (operands.length === 1 && name === 'ln') return textWord(basename(operands[0].text));
  if (operands.length < 2) return null;
  const dest = operands.at(-1);
  // `host:path` is somewhere else.
  return (name === 'rsync' || name === 'scp') && /^[^/]*:/.test(dest.text) ? null : dest;
}

/**
 * A destination and, because it may be a directory, each source's name
 * inside it (`cp x ~/.claude/` writes `~/.claude/x`). `destructive` when the
 * copy can replace or remove what is already there below the destination.
 */
function checkInto(dest, sources, ctx, destructive) {
  if (!dest) return;
  checkWrite(dest, ctx, destructive);
  for (const s of sources) {
    const name = basename(s.text.replace(/\/+\.?$/, ''));
    if (name && name !== '.' && name !== '..')
      checkWrite(textWord(join(dest.text, name), dest), ctx);
  }
}

/** Copies the contents of a directory (`src/`, `src/.`) rather than the directory. */
const copiesContents = (sources) => sources.some((s) => /\/\.?$/.test(s.text));

/** cp, install, ln, rsync, scp: the destination is written; rsync may delete. */
function checkCopy(name) {
  return (args, _prefix, _meta, ctx) => {
    const { options, operands } = splitOptions(args, COPY_VALUES);
    if (name === 'install' && options.some((o) => o.name === '-d' || o.name === '--directory')) {
      for (const o of operands) checkWrite(o, ctx);
      return;
    }
    const removesSources = options.some((o) => o.name === '--remove-source-files');
    const dest = copyDestination(name, options, operands);
    const sources = dest === operands.at(-1) ? operands.slice(0, -1) : operands;
    const destructive =
      (name === 'rsync' &&
        (removesSources || options.some((o) => o.name.startsWith('--delete')))) ||
      copiesContents(sources);
    checkInto(dest, name === 'ln' ? [] : sources, ctx, destructive);
    if (removesSources) for (const o of sources) checkWrite(o, ctx, true);
  };
}

function checkMove(args, _prefix, _meta, ctx) {
  const { options, operands } = splitOptions(
    args,
    new Set(['-t', '--target-directory', '-S', '--suffix']),
  );
  const target = options.find((o) => o.name === '-t' || o.name === '--target-directory');
  const sources = target?.value ? operands : operands.slice(0, -1);
  for (const o of sources) checkWrite(o, ctx, true);
  checkInto(target?.value ?? operands.at(-1), sources, ctx, false);
}

/** tar and unzip unpack into a directory, and may replace anything below it. */
function checkUnpack(name) {
  return (args, _prefix, _meta, ctx) => {
    const words = args.map((a) => a.text);
    // `tar xzf a.tgz`, `tar -xzf`, `tar --extract`; a file named x… is no mode.
    const extracting =
      name === 'unzip' ||
      /^[a-zA-Z]*x[a-zA-Z]*$/.test(words[0] ?? '') ||
      words.some((w) => ['--extract', '--get'].includes(w) || /^-[a-zA-Z]*x/.test(w));
    args.forEach((a, i) => {
      const t = a.text;
      const dirOption = name === 'unzip' ? t === '-d' : t === '-C' || t === '--directory';
      if (dirOption && args[i + 1] && extracting) checkWrite(args[i + 1], ctx, true);
      if (t.startsWith('--directory=') && extracting)
        checkWrite(textWord(t.slice(12), a), ctx, true);
      if (name === 'tar' && !extracting && (t === '-f' || t === '--file') && args[i + 1])
        checkWrite(args[i + 1], ctx);
    });
  };
}

function checkSed(args, _prefix, _meta, ctx) {
  const inPlace = args.some(
    (a) =>
      a.text === '--in-place' || a.text.startsWith('--in-place=') || /^-[a-zA-Z]*i/.test(a.text),
  );
  if (!inPlace) return;
  const { options, operands } = splitOptions(
    args,
    new Set(['-e', '-f', '--expression', '--file', '-l', '--line-length']),
  );
  const scriptOption = options.some((o) => /^(-e|-f|--expression|--file)(=|$)/.test(o.name));
  for (const o of scriptOption ? operands : operands.slice(1)) checkWrite(o, ctx);
}

/** Options naming an output file, inline (`--output=x`) or as the next word. */
function checkOutputOptions(names, { skipCurlO = false } = {}) {
  return (args, _prefix, _meta, ctx) => {
    args.forEach((a, i) => {
      const t = a.text;
      if (names.includes(t) && args[i + 1] && !(skipCurlO && t === '-O'))
        checkWrite(args[i + 1], ctx);
      const inline = names.find((n) => n.startsWith('--') && t.startsWith(`${n}=`));
      if (inline) checkWrite(textWord(t.slice(inline.length + 1), a), ctx);
    });
  };
}

function checkDd(args, _prefix, _meta, ctx) {
  for (const a of args) if (a.text.startsWith('of=')) checkWrite(textWord(a.text.slice(3), a), ctx);
}

const EDITORS = [
  'tee',
  'touch',
  'truncate',
  'mkdir',
  'mkfifo',
  'mknod',
  'chattr',
  'setfacl',
  'vi',
  'vim',
  'nvim',
  'nano',
  'ed',
  'ex',
  'emacs',
  'code',
];

export const fileRules = new Map([
  ...['rm', 'rmdir', 'unlink', 'shred'].map((name) => [name, checkRemove(name)]),
  ['find', checkFind],
  ...EDITORS.map((name) => [name, checkWriter(name)]),
  ...['chmod', 'chown', 'chgrp'].map((name) => [name, checkMode]),
  ...['cp', 'install', 'ln', 'rsync', 'scp'].map((name) => [name, checkCopy(name)]),
  ['mv', checkMove],
  ['dd', checkDd],
  ['sed', checkSed],
  ['sort', checkOutputOptions(['-o', '--output'])],
  ['curl', checkOutputOptions(['-o', '--output', '-O', '--output-dir'], { skipCurlO: true })],
  ['wget', checkOutputOptions(['-O', '--output-document', '-P', '--directory-prefix'])],
  ['tar', checkUnpack('tar')],
  ['unzip', checkUnpack('unzip')],
]);
