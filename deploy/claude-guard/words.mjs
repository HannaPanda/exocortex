/**
 * Words as a command receives them, and the names the guard knows.
 */

import { basename } from 'node:path';

import { globRegex } from './paths.mjs';
import { newWord } from './tokenizer.mjs';

export const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'mksh', 'ash', 'rbash']);
export const PATTERN_KILLERS = new Set(['pkill', 'killall', 'killall5', 'skill', 'snice']);
export const ESCALATORS = new Set([
  'sudo',
  'su',
  'doas',
  'pkexec',
  'runuser',
  'sudoedit',
  'sudo-rs',
  'su-rs',
]);
export const DEPLOY_ENTRY = new Set(['deploy.sh', 'review.mjs', 'reviewer.mjs']);
export const PROCESS_FINDERS = new Set([
  'pgrep',
  'pidof',
  'ps',
  'lsof',
  'fuser',
  'ss',
  'netstat',
  'grep',
  'egrep',
  'awk',
  'sed',
  'pkill',
]);

const INTERPRETERS = new Set([
  'python',
  'python2',
  'python3',
  'node',
  'nodejs',
  'perl',
  'ruby',
  'php',
  'deno',
  'bun',
  'tsx',
  'ts-node',
  'lua',
  'Rscript',
]);

export function isInterpreter(name) {
  return INTERPRETERS.has(name) || /^python3\.\d+$/.test(name) || /^node\d*$/.test(name);
}

/** The command a word names, or null when it is computed at run time. */
export function commandName(word) {
  if (!word || word.dynamic) return null;
  return basename(word.text);
}

/** A command word that is a glob (`/usr/bin/pk?ll`), matched against the names the guard refuses. */
export function globbedName(word) {
  if (!word || !word.glob || word.quoted) return null;
  const re = globRegex(basename(word.text));
  return [...PATTERN_KILLERS, ...ESCALATORS, 'kill'].find((name) => re.test(name)) ?? null;
}

function expandBraces(text) {
  const m = /^(.*?)\{([^{}]*)\}(.*)$/s.exec(text);
  if (!m) return [text];
  let alternatives;
  if (m[2].includes(',')) alternatives = m[2].split(',');
  else {
    const range = /^(-?\d+)\.\.(-?\d+)$/.exec(m[2]);
    if (!range) return [text];
    const [a, b] = [Number(range[1]), Number(range[2])];
    if (Math.abs(b - a) > 64) return [text];
    const step = a <= b ? 1 : -1;
    alternatives = Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => String(a + k * step));
  }
  const out = [];
  for (const alt of alternatives)
    for (const rest of expandBraces(m[3])) out.push(`${m[1]}${alt}${rest}`);
  return out.slice(0, 64);
}

function knownVariable(w, ctx) {
  const m = /^"?\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"?$/.exec(w.raw);
  if (!m || !ctx.vars.has(m[1])) return null;
  const value = ctx.vars.get(m[1]);
  const pieces = w.raw.startsWith('"') ? [value] : value.split(/\s+/).filter(Boolean);
  return pieces.map((piece) => ({ ...newWord(), text: piece, raw: piece, quoted: true }));
}

/**
 * Words as the shell would pass them, as far as that can be known without
 * running anything: brace expansion, splitting at a literal `$IFS`, and a
 * variable the same command line set to a plain value.
 */
export function argumentsOf(words, ctx) {
  const out = [];
  for (const w of words) {
    const known = knownVariable(w, ctx);
    if (known) {
      out.push(...known);
      continue;
    }
    const texts = w.brace && !w.dynamic ? expandBraces(w.text) : [w.text];
    for (const text of texts) {
      if (/\$\{?IFS\}?/.test(w.raw) && !w.quoted) {
        for (const piece of text.split(/\$\{?IFS\}?/).filter(Boolean))
          out.push({ ...w, text: piece, dynamic: /[$`]/.test(piece) });
      } else out.push(texts.length > 1 ? { ...w, text } : w);
    }
  }
  return out;
}

/** Splits arguments into options and operands; `withValue` names options that take the next word. */
export function splitOptions(args, withValue = new Set(), stopAtFirstOperand = false) {
  const options = [];
  const operands = [];
  let done = false;
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (done || text === '-' || !text.startsWith('-')) {
      operands.push(args[i]);
      done ||= stopAtFirstOperand;
    } else if (text === '--') done = true;
    else if (withValue.has(text)) options.push({ name: text, value: args[++i] });
    else options.push({ name: text, value: null });
  }
  return { options, operands };
}

/** Whether a short-option cluster (`-rf`, not `--rf`) contains `letter`. */
export function shortHas(text, letter) {
  return /^-[a-zA-Z0-9]+$/.test(text) && text.slice(1).includes(letter);
}

export function isRecursiveRm(args) {
  return args.some(
    (a) => a.text === '--recursive' || shortHas(a.text, 'r') || shortHas(a.text, 'R'),
  );
}
